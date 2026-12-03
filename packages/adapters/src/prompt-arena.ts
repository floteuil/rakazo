import {
  maskSensitiveData,
  normalizeOpenRouterModelId,
  OPENROUTER_DEFAULT_MODEL_ID,
  type PromptArenaCandidateResult,
  type PromptArenaRunInput,
  type PromptArenaRunOutput,
  scoreArenaResponse,
} from "@rakazo/contracts";
import { RakazoFreePolicyEngine } from "./free-policy-engine.js";
import { OmniRouteInferenceTransport } from "./omniroute-transport.js";

/**
 * Exécuteur Prompt Arena A/B (Lot P3 · Axe 8).
 *
 * Compare en parallèle 2 à 3 variantes d'instructions ou de pistes d'inférence
 * (`omniroute_free` à $0.0000 par défaut ou `openrouter`), chronomètre la latence,
 * mesure les tokens, assainit tout secret sortant et calcule un score comparatif déterministe.
 */

export interface ExecutePromptArenaOptions {
  omnirouteBaseUrl?: string;
  omnirouteApiKey?: string;
  openRouterApiKey?: string;
  fetchFn?: typeof fetch;
}

async function runOpenRouterSinglePass(params: {
  model: string;
  apiKey: string;
  systemPrompt: string;
  userPrompt: string;
  fetchFn: typeof fetch;
}): Promise<{
  text: string;
  promptTokens: number;
  completionTokens: number;
}> {
  const res = await params.fetchFn("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: params.model,
      max_tokens: 900,
      messages: [
        { role: "system", content: params.systemPrompt },
        { role: "user", content: params.userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    throw new Error(`OpenRouter HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const text = String(data.choices?.[0]?.message?.content ?? "").trim();
  return {
    text,
    promptTokens: Number(data.usage?.prompt_tokens ?? 0),
    completionTokens: Number(data.usage?.completion_tokens ?? 0),
  };
}

export async function executePromptArena(
  input: PromptArenaRunInput,
  options: ExecutePromptArenaOptions = {},
): Promise<PromptArenaRunOutput> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const cleanUserPrompt = maskSensitiveData(input.testPrompt);
  const freeEngine = new RakazoFreePolicyEngine();

  const results: PromptArenaCandidateResult[] = await Promise.all(
    input.candidates.map(async (candidate) => {
      const t0 = Date.now();
      const cleanSysPrompt = maskSensitiveData(candidate.systemPrompt);

      if (candidate.track === "openrouter") {
        const apiKey = options.openRouterApiKey ?? process.env.OPENROUTER_API_KEY?.trim();
        const model = normalizeOpenRouterModelId(candidate.modelId) ?? OPENROUTER_DEFAULT_MODEL_ID;
        if (!apiKey) {
          return {
            id: candidate.id,
            label: candidate.label,
            ok: false,
            provider: "openrouter",
            model,
            isFree: false,
            durationMs: Date.now() - t0,
            promptTokens: 0,
            completionTokens: 0,
            responseText: "",
            score: { structure: 0, actionability: 0, conciseness: 0, overall: 0 },
            error: "Clé OPENROUTER_API_KEY absente pour ce candidat OpenRouter.",
          };
        }

        try {
          const out = await runOpenRouterSinglePass({
            model,
            apiKey,
            systemPrompt: cleanSysPrompt,
            userPrompt: cleanUserPrompt,
            fetchFn,
          });
          const durationMs = Date.now() - t0;
          const redactedText = maskSensitiveData(out.text);
          return {
            id: candidate.id,
            label: candidate.label,
            ok: true,
            provider: "openrouter",
            model,
            isFree: model.endsWith(":free"),
            durationMs,
            promptTokens: out.promptTokens,
            completionTokens: out.completionTokens,
            responseText: redactedText,
            score: scoreArenaResponse(redactedText, cleanUserPrompt, durationMs),
          };
        } catch (err) {
          return {
            id: candidate.id,
            label: candidate.label,
            ok: false,
            provider: "openrouter",
            model,
            isFree: false,
            durationMs: Date.now() - t0,
            promptTokens: 0,
            completionTokens: 0,
            responseText: "",
            score: { structure: 0, actionability: 0, conciseness: 0, overall: 0 },
            error: maskSensitiveData(err instanceof Error ? err.message : String(err)),
          };
        }
      }

      // Piste OmniRoute ($0.0000 strict)
      const route = freeEngine.resolveRoute(["reasoning"]);
      const freeModel = candidate.modelId?.trim().startsWith("combo/")
        ? candidate.modelId.trim()
        : route.model;
      const transport = new OmniRouteInferenceTransport({
        baseUrl: options.omnirouteBaseUrl,
        apiKey: options.omnirouteApiKey,
        defaultModel: freeModel,
      });

      try {
        let assembled = "";
        let promptTokens = 0;
        let completionTokens = 0;
        let resolvedProvider = "omniroute";
        let resolvedModel = freeModel;

        for await (const chunk of transport.stream({
          model: freeModel,
          messages: [
            { role: "system", content: cleanSysPrompt },
            { role: "user", content: cleanUserPrompt },
          ],
          maxTokens: 900,
        })) {
          if (chunk.type === "text" && chunk.text) assembled += chunk.text;
          if (chunk.type === "usage" && chunk.usage) {
            promptTokens = chunk.usage.inputTokens ?? promptTokens;
            completionTokens = chunk.usage.outputTokens ?? completionTokens;
            if (chunk.usage.resolvedProvider) resolvedProvider = chunk.usage.resolvedProvider;
            if (chunk.usage.resolvedModel) resolvedModel = chunk.usage.resolvedModel;
          }
        }

        const durationMs = Date.now() - t0;
        const redactedText = maskSensitiveData(assembled.trim());
        return {
          id: candidate.id,
          label: candidate.label,
          ok: redactedText.length > 0,
          provider: resolvedProvider,
          model: resolvedModel,
          isFree: true,
          durationMs,
          promptTokens:
            promptTokens || Math.ceil((cleanSysPrompt.length + cleanUserPrompt.length) / 4),
          completionTokens: completionTokens || Math.ceil(redactedText.length / 4),
          responseText: redactedText,
          score: scoreArenaResponse(redactedText, cleanUserPrompt, durationMs),
        };
      } catch (err) {
        return {
          id: candidate.id,
          label: candidate.label,
          ok: false,
          provider: "omniroute",
          model: freeModel,
          isFree: true,
          durationMs: Date.now() - t0,
          promptTokens: 0,
          completionTokens: 0,
          responseText: "",
          score: { structure: 0, actionability: 0, conciseness: 0, overall: 0 },
          error: maskSensitiveData(err instanceof Error ? err.message : String(err)),
        };
      }
    }),
  );

  const valid = results.filter((r) => r.ok);
  valid.sort((a, b) => b.score.overall - a.score.overall || a.durationMs - b.durationMs);
  return {
    testPrompt: cleanUserPrompt,
    winnerCandidateId: valid[0]?.id ?? null,
    results,
  };
}
