/**
 * Moteur d'édition chirurgicale & Diff visuel pour Rakazo VibeCode.
 *
 * Combine trois innovations éprouvées des meilleurs agents 2026 :
 *  1. Ancrage par hash de ligne (`42#a9f1`, inspiré d'Oh My OpenAgent) : vérifie que la
 *     ligne ciblée n'a pas changé depuis sa lecture avant d'appliquer un patch.
 *  2. SEARCH/REPLACE + `RelativeIndenter` (inspiré d'Aider `search_replace.py`) : tolère
 *     les décalages d'indentation tout en préservant l'indentation cible exacte.
 *  3. Diff ligne par ligne compact + Snapshots pré-édition (inspiré de Continue `myers.ts`
 *     et OpenCode `snapshot.ts`) pour permettre le rollback en 1 clic dans le fil.
 */

export interface SearchReplaceEdit {
  search: string;
  replace: string;
  replaceAll?: boolean;
}

export interface HashAnchorEdit {
  startAnchor: string;
  endAnchor?: string;
  replace: string;
}

export type SurgicalPatchEdit = SearchReplaceEdit | HashAnchorEdit;

export interface ApplyPatchSuccess {
  ok: true;
  updatedContent: string;
  appliedCount: number;
  strategies: Array<"exact" | "relative_indent" | "hash_anchor">;
}

export interface ApplyPatchFailure {
  ok: false;
  error: string;
}

export type ApplyPatchResult = ApplyPatchSuccess | ApplyPatchFailure;

export interface CompactDiffLine {
  type: "context" | "add" | "remove";
  text: string;
}

export interface CompactLineDiffSummary {
  additions: number;
  deletions: number;
  previewLines: CompactDiffLine[];
  truncated: boolean;
}

/**
 * Calcule un condensat hexadécimal court (4 caractères FNV-1a) pour une ligne normalisée.
 */
export function computeLineHash4(line: string): string {
  const normalized = line.replace(/\r$/, "").trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return ((hash >>> 0) & 0xffff).toString(16).padStart(4, "0");
}

/**
 * Formate un contenu texte avec préfixe `ligne#hash4 | ...` pour lecture ancrée.
 */
export function formatContentWithLineHashes(content: string, startLine = 1): string {
  const lines = content.split("\n");
  return lines
    .map((line, idx) => `${startLine + idx}#${computeLineHash4(line)} | ${line}`)
    .join("\n");
}

/**
 * Parse une ancre au format `<lineNumber>#<hex4>`.
 */
export function parseLineAnchor(anchor: string): { line: number; hash: string } | null {
  const m = anchor.trim().match(/^(\d+)#([0-9a-fA-F]{4})$/);
  if (!m) return null;
  const line = Number.parseInt(m[1]!, 10);
  if (!Number.isFinite(line) || line < 1) return null;
  return { line, hash: m[2]!.toLowerCase() };
}

/**
 * Parse les blocs Aider `<<<<<<< SEARCH ... ======= ... >>>>>>> REPLACE`.
 */
export function parseSearchReplaceBlocks(patchText: string): SearchReplaceEdit[] {
  const normalized = patchText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const edits: SearchReplaceEdit[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^<{5,9}\s*SEARCH\s*$/.test(line)) {
      i += 1;
      const searchLines: string[] = [];
      while (i < lines.length && !/^={5,9}\s*$/.test(lines[i]!)) {
        searchLines.push(lines[i]!);
        i += 1;
      }
      if (i >= lines.length) {
        throw new Error("Bloc SEARCH/REPLACE incomplet : séparateur '=======' manquant.");
      }
      i += 1; // skip =======
      const replaceLines: string[] = [];
      while (i < lines.length && !/^>{5,9}\s*REPLACE\s*$/.test(lines[i]!)) {
        replaceLines.push(lines[i]!);
        i += 1;
      }
      if (i >= lines.length) {
        throw new Error("Bloc SEARCH/REPLACE incomplet : marqueur '>>>>>>> REPLACE' manquant.");
      }
      i += 1; // skip >>>>>>> REPLACE
      edits.push({
        search: searchLines.join("\n"),
        replace: replaceLines.join("\n"),
      });
      continue;
    }
    i += 1;
  }

  return edits;
}

function leadingWhitespace(line: string): string {
  const m = line.match(/^([ \t]*)/);
  return m ? m[1]! : "";
}

function minNonEmptyIndent(lines: string[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const indent = leadingWhitespace(line).length;
    if (indent < min) min = indent;
  }
  return Number.isFinite(min) ? min : 0;
}

function dedentBlock(block: string): { lines: string[]; baseIndent: number } {
  const lines = block.split("\n");
  const baseIndent = minNonEmptyIndent(lines);
  return {
    baseIndent,
    lines: lines.map((line) => (line.trim().length === 0 ? "" : line.slice(baseIndent))),
  };
}

function reindentBlock(
  block: string,
  targetIndentPrefix: string,
  sourceBaseIndent: number,
): string {
  return block
    .split("\n")
    .map((line) => {
      if (line.trim().length === 0) return "";
      const stripped = line.slice(Math.min(sourceBaseIndent, leadingWhitespace(line).length));
      return `${targetIndentPrefix}${stripped}`;
    })
    .join("\n");
}

function isHashAnchorEdit(edit: SurgicalPatchEdit): edit is HashAnchorEdit {
  return "startAnchor" in edit && typeof edit.startAnchor === "string";
}

function applyHashAnchorEdit(content: string, edit: HashAnchorEdit): ApplyPatchResult {
  const start = parseLineAnchor(edit.startAnchor);
  if (!start) {
    return {
      ok: false,
      error: `Ancre startAnchor invalide '${edit.startAnchor}' (attendu : 'ligne#hash4', ex: '12#a9f1').`,
    };
  }
  const end = edit.endAnchor ? parseLineAnchor(edit.endAnchor) : start;
  if (!end) {
    return {
      ok: false,
      error: `Ancre endAnchor invalide '${edit.endAnchor}' (attendu : 'ligne#hash4').`,
    };
  }
  if (end.line < start.line) {
    return {
      ok: false,
      error: `Plage d'ancres invalide : fin (${end.line}) < début (${start.line}).`,
    };
  }

  const lines = content.split("\n");
  if (start.line > lines.length || end.line > lines.length) {
    return {
      ok: false,
      error: `Ligne hors bornes (${end.line} > ${lines.length} lignes dans le fichier).`,
    };
  }

  const actualStartHash = computeLineHash4(lines[start.line - 1]!);
  if (actualStartHash !== start.hash) {
    return {
      ok: false,
      error: `Conflit de hash à la ligne ${start.line} : attendu '${start.hash}', observé '${actualStartHash}'. Relisez le fichier avant d'éditer.`,
    };
  }
  const actualEndHash = computeLineHash4(lines[end.line - 1]!);
  if (actualEndHash !== end.hash) {
    return {
      ok: false,
      error: `Conflit de hash à la ligne ${end.line} : attendu '${end.hash}', observé '${actualEndHash}'. Relisez le fichier avant d'éditer.`,
    };
  }

  const replacementLines =
    edit.replace === "" ? [] : edit.replace.replace(/\r\n/g, "\n").split("\n");
  const nextLines = [
    ...lines.slice(0, start.line - 1),
    ...replacementLines,
    ...lines.slice(end.line),
  ];

  return {
    ok: true,
    updatedContent: nextLines.join("\n"),
    appliedCount: 1,
    strategies: ["hash_anchor"],
  };
}

function applySearchReplaceSingle(content: string, edit: SearchReplaceEdit): ApplyPatchResult {
  const search = edit.search.replace(/\r\n/g, "\n");
  const replace = edit.replace.replace(/\r\n/g, "\n");

  if (!search) {
    return {
      ok: false,
      error: "Bloc SEARCH vide : utilisez startAnchor ou write_file pour un fichier vide.",
    };
  }

  // 1. Correspondance exacte
  const firstIdx = content.indexOf(search);
  if (firstIdx !== -1) {
    const secondIdx = content.indexOf(search, firstIdx + search.length);
    if (secondIdx !== -1 && !edit.replaceAll) {
      return {
        ok: false,
        error:
          "Bloc SEARCH ambigu (trouvé plusieurs fois). Ajoutez 1-2 lignes de contexte ou passez replaceAll=true.",
      };
    }
    const updated = edit.replaceAll
      ? content.split(search).join(replace)
      : `${content.slice(0, firstIdx)}${replace}${content.slice(firstIdx + search.length)}`;
    return {
      ok: true,
      updatedContent: updated,
      appliedCount: 1,
      strategies: ["exact"],
    };
  }

  // 2. Correspondance tolérante à l'indentation (Aider RelativeIndenter style)
  const fileLines = content.split("\n");
  const dedentedSearch = dedentBlock(search);
  const sLines = dedentedSearch.lines;
  if (sLines.length === 0) {
    return { ok: false, error: "Bloc SEARCH introuvable dans le fichier." };
  }

  const matches: Array<{ startLine: number; targetIndent: string }> = [];
  for (let start = 0; start <= fileLines.length - sLines.length; start += 1) {
    const slice = fileLines.slice(start, start + sLines.length);
    const sliceDedent = dedentBlock(slice.join("\n"));
    let equal = true;
    for (let j = 0; j < sLines.length; j += 1) {
      if (sliceDedent.lines[j] !== sLines[j]) {
        equal = false;
        break;
      }
    }
    if (equal) {
      const firstNonEmpty = slice.find((l) => l.trim().length > 0) ?? "";
      matches.push({ startLine: start, targetIndent: leadingWhitespace(firstNonEmpty) });
    }
  }

  if (matches.length === 0) {
    return {
      ok: false,
      error: `Bloc SEARCH introuvable (${sLines[0]?.slice(0, 60) ?? ""}…). Relisez le fichier pour vérifier le contenu exact.`,
    };
  }
  if (matches.length > 1 && !edit.replaceAll) {
    return {
      ok: false,
      error: `Bloc SEARCH ambigu même après normalisation d'indentation (${matches.length} occurrences).`,
    };
  }

  const nextLines = [...fileLines];
  const targets = edit.replaceAll ? [...matches].reverse() : [matches[0]!];
  for (const m of targets) {
    const reindented = reindentBlock(replace, m.targetIndent, dedentedSearch.baseIndent).split(
      "\n",
    );
    nextLines.splice(m.startLine, sLines.length, ...reindented);
  }

  return {
    ok: true,
    updatedContent: nextLines.join("\n"),
    appliedCount: 1,
    strategies: ["relative_indent"],
  };
}

/**
 * Applique séquentiellement une liste de patchs (Search/Replace ou Hash-Anchored) sur un contenu UTF-8.
 */
export function applySurgicalPatch(
  originalContent: string,
  edits: readonly SurgicalPatchEdit[],
): ApplyPatchResult {
  if (!Array.isArray(edits) || edits.length === 0) {
    return { ok: false, error: "Aucun edit fourni." };
  }

  let current = originalContent.replace(/\r\n/g, "\n");
  let appliedCount = 0;
  const strategies: Array<"exact" | "relative_indent" | "hash_anchor"> = [];

  for (const edit of edits) {
    const step = isHashAnchorEdit(edit)
      ? applyHashAnchorEdit(current, edit)
      : applySearchReplaceSingle(current, edit);
    if (!step.ok) {
      return step;
    }
    current = step.updatedContent;
    appliedCount += step.appliedCount;
    strategies.push(...step.strategies);
  }

  return {
    ok: true,
    updatedContent: current,
    appliedCount,
    strategies,
  };
}

/**
 * Calcule un diff ligne par ligne léger (LCS borné) pour l'affichage UI et le suivi de modifications.
 */
export function computeCompactLineDiff(
  oldContent: string,
  newContent: string,
  maxPreviewLines = 60,
): CompactLineDiffSummary {
  const a = oldContent === "" ? [] : oldContent.replace(/\r\n/g, "\n").split("\n");
  const b = newContent === "" ? [] : newContent.replace(/\r\n/g, "\n").split("\n");

  // Repli linéaire rapide pour les très gros fichiers afin d'éviter O(N*M) sur > 1500 lignes
  if (a.length * b.length > 400_000) {
    const oldSet = new Set(a);
    const newSet = new Set(b);
    const previewLines: CompactDiffLine[] = [];
    let additions = 0;
    let deletions = 0;
    for (const line of a) {
      if (!newSet.has(line)) {
        deletions += 1;
        if (previewLines.length < maxPreviewLines)
          previewLines.push({ type: "remove", text: line });
      }
    }
    for (const line of b) {
      if (!oldSet.has(line)) {
        additions += 1;
        if (previewLines.length < maxPreviewLines) previewLines.push({ type: "add", text: line });
      }
    }
    return {
      additions,
      deletions,
      previewLines,
      truncated: additions + deletions > maxPreviewLines,
    };
  }

  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));

  for (let i = n - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j -= 1) {
      row[j] = a[i] === b[j] ? nextRow[j + 1]! + 1 : Math.max(nextRow[j]!, row[j + 1]!);
    }
  }

  const rawDiff: CompactDiffLine[] = [];
  let i = 0;
  let j = 0;
  let additions = 0;
  let deletions = 0;

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rawDiff.push({ type: "context", text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      deletions += 1;
      rawDiff.push({ type: "remove", text: a[i]! });
      i += 1;
    } else {
      additions += 1;
      rawDiff.push({ type: "add", text: b[j]! });
      j += 1;
    }
  }
  while (i < n) {
    deletions += 1;
    rawDiff.push({ type: "remove", text: a[i]! });
    i += 1;
  }
  while (j < m) {
    additions += 1;
    rawDiff.push({ type: "add", text: b[j]! });
    j += 1;
  }

  // Ne garder que les lignes modifiées + 1 ligne de contexte adjacente
  const kept: CompactDiffLine[] = [];
  for (let idx = 0; idx < rawDiff.length; idx += 1) {
    const entry = rawDiff[idx]!;
    const isChanged = entry.type !== "context";
    const nearChanged =
      rawDiff[idx - 1]?.type === "add" ||
      rawDiff[idx - 1]?.type === "remove" ||
      rawDiff[idx + 1]?.type === "add" ||
      rawDiff[idx + 1]?.type === "remove";
    if (isChanged || nearChanged) {
      kept.push(entry);
    }
  }

  return {
    additions,
    deletions,
    previewLines: kept.slice(0, maxPreviewLines),
    truncated: kept.length > maxPreviewLines,
  };
}
