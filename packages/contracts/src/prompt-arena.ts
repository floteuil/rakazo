import * as z from "zod";

/**
 * Prompt Arena — Banc d'Essai Comparatif A/B (Lot P3 · Axe 8).
 *
 * Permet de comparer deux variantes d'instructions ou deux pistes d'inférence
 * (ex. OmniRoute $0.00 vs OpenRouter / Brouillon A vs Brouillon B) sur un même
 * prompt de test, avec score qualité déterministe (0 token), latence et budget.
 */

export const PromptArenaTrackSchema = z.enum(["omniroute_free", "openrouter"]);
export type PromptArenaTrack = z.infer<typeof PromptArenaTrackSchema>;

export const PromptArenaCandidateInputSchema = z.object({
  id: z.string().min(1).max(32),
  label: z.string().trim().min(1).max(60),
  systemPrompt: z.string().trim().min(1).max(8000),
  track: PromptArenaTrackSchema.default("omniroute_free"),
  modelId: z.string().trim().max(160).optional(),
});
export type PromptArenaCandidateInput = z.infer<typeof PromptArenaCandidateInputSchema>;

export const PromptArenaRunInputSchema = z.object({
  testPrompt: z.string().trim().min(3).max(4000),
  candidates: z
    .array(PromptArenaCandidateInputSchema)
    .min(2, "Au moins 2 candidats requis pour une comparaison Arena")
    .max(3, "Maximum 3 candidats par session Arena"),
});
export type PromptArenaRunInput = z.infer<typeof PromptArenaRunInputSchema>;

export const PromptArenaScoreSchema = z.object({
  structure: z.number().int().min(0).max(100),
  actionability: z.number().int().min(0).max(100),
  conciseness: z.number().int().min(0).max(100),
  overall: z.number().int().min(0).max(100),
});
export type PromptArenaScore = z.infer<typeof PromptArenaScoreSchema>;

export const PromptArenaCandidateResultSchema = z.object({
  id: z.string(),
  label: z.string(),
  ok: z.boolean(),
  provider: z.string(),
  model: z.string(),
  isFree: z.boolean(),
  durationMs: z.number().nonnegative(),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  responseText: z.string(),
  score: PromptArenaScoreSchema,
  error: z.string().optional(),
});
export type PromptArenaCandidateResult = z.infer<typeof PromptArenaCandidateResultSchema>;

export const PromptArenaRunOutputSchema = z.object({
  testPrompt: z.string(),
  winnerCandidateId: z.string().nullable(),
  results: z.array(PromptArenaCandidateResultSchema),
});
export type PromptArenaRunOutput = z.infer<typeof PromptArenaRunOutputSchema>;

/**
 * Évalue objectivement la qualité structurelle d'une réponse Arena sans consommer de tokens LLM.
 */
export function scoreArenaResponse(
  responseText: string,
  testPrompt: string,
  durationMs: number,
): PromptArenaScore {
  const clean = (responseText ?? "").trim();
  if (!clean) {
    return { structure: 0, actionability: 0, conciseness: 0, overall: 0 };
  }

  let structure = 35;
  if (/^#{1,3}\s+/m.test(clean) || /^\d+\.\s+/m.test(clean)) structure += 25;
  if (/^[-*]\s+/m.test(clean)) structure += 20;
  if (/```/.test(clean) || /\|.+\|/.test(clean)) structure += 20;
  structure = Math.min(100, structure);

  const queryKeywords = Array.from(
    new Set(
      testPrompt
        .toLowerCase()
        .split(/[^a-z0-9àâäéèêëîïôöùûüç]+/i)
        .filter((w) => w.length >= 4),
    ),
  );
  const lower = clean.toLowerCase();
  const matchedKeywords = queryKeywords.filter((w) => lower.includes(w)).length;
  const keywordRatio =
    queryKeywords.length > 0 ? Math.min(1, matchedKeywords / Math.min(queryKeywords.length, 5)) : 1;

  let actionability = Math.round(45 + keywordRatio * 35);
  if (/(?:étape|plan|vérifi|risque|action|commande|fichier)/i.test(clean)) {
    actionability += 20;
  }
  actionability = Math.min(100, actionability);

  const len = clean.length;
  let conciseness = 90;
  if (len < 60) conciseness = 45;
  else if (len > 4500) conciseness = 65;
  else if (durationMs > 12_000) conciseness = 75;

  const overall = Math.round(structure * 0.35 + actionability * 0.45 + conciseness * 0.2);
  return { structure, actionability, conciseness, overall };
}
