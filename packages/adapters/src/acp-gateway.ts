import {
  type AcpExternalInvokeRequest,
  type AcpExternalInvokeResult,
  maskSensitiveData,
  validateAcpEndpointUrl,
} from "@rakazo/contracts";

/**
 * Passerelle sortante ACP / A2A souveraine (inspirée d'OpenHands Agent Canvas
 * et Google Gemini CLI `a2a-server`).
 *
 * Strictement opt-in : échoue en sécurité (`ok: false`) tant que `RAKAZO_ACP_ALLOWLIST`
 * n'autorise pas explicitement le domaine cible. Masque tout secret sortant.
 */

export function parseAcpAllowlist(
  rawEnv: string | undefined = process.env.RAKAZO_ACP_ALLOWLIST,
): string[] {
  return (rawEnv ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export async function invokeAcpExternalAgent(
  request: AcpExternalInvokeRequest,
  options: {
    allowlist?: readonly string[];
    signal?: AbortSignal;
  } = {},
): Promise<AcpExternalInvokeResult> {
  const startedAt = Date.now();
  const allowlist = options.allowlist ?? parseAcpAllowlist();
  const urlCheck = validateAcpEndpointUrl(request.endpointUrl, allowlist);

  if (!urlCheck.ok) {
    return {
      ok: false,
      agentId: request.agentId,
      error: urlCheck.error,
      durationMs: Date.now() - startedAt,
    };
  }

  const redactedPrompt = maskSensitiveData(request.prompt);
  const timeoutMs = Math.min(Math.max(1000, request.timeoutMs ?? 25_000), 45_000);

  try {
    const response = await fetch(urlCheck.url.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Rakazo-Protocol": "a2a/1.0",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: `rakazo_${Date.now()}`,
        method: "tasks/send",
        params: {
          agentId: request.agentId,
          executionMode: request.executionMode ?? "plan",
          message: {
            role: "user",
            parts: [{ type: "text", text: redactedPrompt }],
          },
        },
      }),
      signal: options.signal ?? AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      return {
        ok: false,
        endpointHost: urlCheck.host,
        agentId: request.agentId,
        error: `Réponse HTTP ${response.status} depuis l'agent externe ${urlCheck.host}.`,
        durationMs: Date.now() - startedAt,
      };
    }

    const rawText = await response.text();
    let parsedOutput = rawText;
    try {
      const parsed = JSON.parse(rawText) as {
        result?: {
          output?: unknown;
          text?: unknown;
          message?: { parts?: Array<{ text?: string }> };
        };
        error?: { message?: string };
      };
      if (parsed.error?.message) {
        return {
          ok: false,
          endpointHost: urlCheck.host,
          agentId: request.agentId,
          error: maskSensitiveData(String(parsed.error.message)),
          durationMs: Date.now() - startedAt,
        };
      }
      const partText = parsed.result?.message?.parts
        ?.map((p) => p.text ?? "")
        .filter(Boolean)
        .join("\n");
      const candidate = partText || parsed.result?.output || parsed.result?.text;
      if (typeof candidate === "string") {
        parsedOutput = candidate;
      }
    } catch {
      // Conserver texte brut si non JSON
    }

    return {
      ok: true,
      endpointHost: urlCheck.host,
      agentId: request.agentId,
      output: maskSensitiveData(parsedOutput).slice(0, 12_000),
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      endpointHost: urlCheck.host,
      agentId: request.agentId,
      error: maskSensitiveData(error instanceof Error ? error.message : String(error)),
      durationMs: Date.now() - startedAt,
    };
  }
}
