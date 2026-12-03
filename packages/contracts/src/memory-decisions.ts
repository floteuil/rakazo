import * as z from "zod";

/**
 * Journal d'audit des décisions mémoire (`MemoryDecisions`, inspiré de Kilo Code `kilo-memory/decisions.ts`).
 *
 * Trace chaque opération sur la mémoire durable (`accepted`, `duplicate_skipped`,
 * `secret_rejected`, `safety_rejected`, `evicted_lru`) dans `.rakazo/memory-decisions.json`
 * sans jamais polluer `<durable_memory>` envoyé au LLM.
 */

export const MEMORY_DECISIONS_PATH = ".rakazo/memory-decisions.json";
export const MAX_MEMORY_DECISIONS = 150;

export const MemoryDecisionKindSchema = z.enum([
  "accepted",
  "duplicate_skipped",
  "secret_rejected",
  "safety_rejected",
  "evicted_lru",
]);
export type MemoryDecisionKind = z.infer<typeof MemoryDecisionKindSchema>;

export const MemoryDecisionEntrySchema = z.object({
  id: z.string().min(1),
  timestamp: z.string(),
  kind: MemoryDecisionKindSchema,
  path: z.string().min(1),
  summary: z.string().max(320),
  reasonFr: z.string().max(320).optional(),
  runId: z.string().optional(),
  threadId: z.string().optional(),
});
export type MemoryDecisionEntry = z.infer<typeof MemoryDecisionEntrySchema>;

/**
 * Détecte si l'intégralité des nouvelles lignes significatives existe déjà dans la mémoire active
 * pour éviter la duplication en boucle et économiser le budget de lignes/tokens.
 */
export function detectDuplicateMemoryContent(
  existingContent: string,
  candidateContent: string,
): { duplicate: boolean; matchedLine?: string } {
  const existingLines = new Set(
    (existingContent ?? "")
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim().toLowerCase())
      .filter((line) => line.length >= 6),
  );
  if (existingLines.size === 0) {
    return { duplicate: false };
  }

  const candidateLines = (candidateContent ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length >= 6);

  if (candidateLines.length === 0) {
    return { duplicate: false };
  }

  let matchedLine: string | undefined;
  let matches = 0;
  for (const line of candidateLines) {
    if (existingLines.has(line.toLowerCase())) {
      matches += 1;
      matchedLine ??= line;
    }
  }

  return {
    duplicate: matches === candidateLines.length,
    ...(matchedLine ? { matchedLine } : {}),
  };
}

export function parseMemoryDecisionsDocument(rawJson: string): MemoryDecisionEntry[] {
  if (!rawJson || !rawJson.trim()) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    const entries: MemoryDecisionEntry[] = [];
    for (const item of parsed) {
      const check = MemoryDecisionEntrySchema.safeParse(item);
      if (check.success) entries.push(check.data);
    }
    return entries.slice(-MAX_MEMORY_DECISIONS);
  } catch {
    return [];
  }
}

export function appendMemoryDecisionEntry(
  existingEntries: readonly MemoryDecisionEntry[],
  newEntry: MemoryDecisionEntry,
  maxEntries: number = MAX_MEMORY_DECISIONS,
): MemoryDecisionEntry[] {
  const next = [...existingEntries, newEntry];
  if (next.length > maxEntries) {
    return next.slice(-maxEntries);
  }
  return next;
}
