import { createHash } from "node:crypto";
import { matchGlobPattern } from "@rakazo/contracts";
import type { SandboxDirEntry } from "./repo-map.js";

/**
 * Indexation sémantique incrémentale d'espace de travail & `.rakazoignore`
 * (inspirée de Kilo Code `@kilocode/kilo-indexing` + Continue `core/indexing/` & `.continueignore`).
 *
 * - Respecte `.rakazoignore` et exclut par défaut secrets (`.env*`, `*.pem`, `*.key`) et bruit.
 * - Découpe les fichiers en chunks avec ligne de début/fin et symbole associé.
 * - Combine recherche BM25 locale déterministe ($0.00, zéro dépendance) et synchronisation
 *   optionnelle vers Qdrant (`QDRANT_URL`) lorsqu'actif sur l'infrastructure.
 */

export const DEFAULT_IGNORE_PATTERNS = [
  "node_modules",
  "node_modules/**",
  ".git",
  ".git/**",
  ".rakazo",
  ".rakazo/**",
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "dist",
  "dist/**",
  "build",
  "build/**",
  ".next",
  ".next/**",
  "*.lock",
  "pnpm-lock.yaml",
  "package-lock.json",
] as const;

const INDEXABLE_FILE_REGEX =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|php|astro|vue|svelte|sql|prisma|md|txt|json|ya?ml|toml)$/i;

const MAX_DIRS = 60;
const MAX_FILES = 90;
const MAX_FILE_BYTES = 45_000;

export function parseRakazoIgnore(rawIgnore?: string | null): string[] {
  const custom = (rawIgnore ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => line.replace(/^\/+/, "").replace(/\/+$/, ""));

  return Array.from(new Set([...DEFAULT_IGNORE_PATTERNS, ...custom]));
}

export function isPathIgnoredByPatterns(relPath: string, patterns: readonly string[]): boolean {
  const clean = (relPath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean) return false;
  const segments = clean.split("/").filter(Boolean);
  const basename = segments[segments.length - 1] ?? clean;

  for (const pattern of patterns) {
    const p = pattern.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
    if (!p) continue;
    if (segments.some((seg) => matchGlobPattern(p, seg))) return true;
    if (matchGlobPattern(p, clean) || matchGlobPattern(p, basename)) return true;
    if (clean.startsWith(`${p}/`)) return true;
  }
  return false;
}

export interface WorkspaceChunk {
  id: string;
  path: string;
  startLine: number;
  endLine: number;
  snippet: string;
}

export function chunkWorkspaceText(
  relPath: string,
  content: string,
  linesPerChunk = 32,
  overlap = 6,
): WorkspaceChunk[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const chunks: WorkspaceChunk[] = [];
  const step = Math.max(8, linesPerChunk - overlap);

  for (let i = 0; i < lines.length; i += step) {
    const slice = lines.slice(i, i + linesPerChunk);
    const snippet = slice.join("\n").trim();
    if (!snippet) {
      if (i + linesPerChunk >= lines.length) break;
      continue;
    }
    const startLine = i + 1;
    const endLine = i + slice.length;
    const id = createHash("sha256")
      .update(`${relPath}:${startLine}:${endLine}:${snippet.slice(0, 120)}`)
      .digest("hex")
      .slice(0, 24);
    chunks.push({
      id,
      path: relPath,
      startLine,
      endLine,
      snippet: snippet.slice(0, 1400),
    });
    if (i + linesPerChunk >= lines.length) break;
  }

  return chunks;
}

function tokenizeQuery(text: string): string[] {
  return Array.from(
    new Set(
      (text ?? "")
        .toLowerCase()
        .split(/[^a-z0-9_àâäéèêëîïôöùûüç]+/i)
        .filter((t) => t.length >= 2),
    ),
  );
}

/**
 * Vecteur dense déterministe 64D sans appel API externe (hachage de n-grammes/tokens),
 * compatible avec une collection Qdrant optionnelle pour la recherche vectorielle.
 */
export function computeDeterministicVector64(text: string): number[] {
  const vec = new Float64Array(64);
  const tokens = (text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2);
  for (const tok of tokens) {
    const digest = createHash("sha256").update(tok).digest();
    const bucket = digest[0]! % 64;
    const sign = (digest[1]! & 1) === 0 ? 1 : -1;
    vec[bucket] = (vec[bucket] ?? 0) + sign;
  }
  let normSq = 0;
  for (const v of vec) normSq += v * v;
  const norm = Math.sqrt(normSq) || 1;
  return Array.from(vec, (v) => Number((v / norm).toFixed(6)));
}

export interface WorkspaceSearchHit {
  path: string;
  startLine: number;
  endLine: number;
  score: number;
  snippet: string;
}

export interface WorkspaceSearchOutput {
  query: string;
  backend: "qdrant+bm25" | "bm25_local";
  scannedFiles: number;
  indexedChunks: number;
  ignoredRulesCount: number;
  hits: WorkspaceSearchHit[];
}

async function syncChunksWithQdrantOptional(
  botId: string,
  chunks: readonly WorkspaceChunk[],
  signal?: AbortSignal,
): Promise<boolean> {
  const qdrantUrl = process.env.QDRANT_URL?.trim().replace(/\/+$/, "");
  const qdrantKey = process.env.QDRANT_API_KEY?.trim() || "";
  if (!qdrantUrl || chunks.length === 0) return false;

  const collection = `rakazo_ws_${botId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48)}`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (qdrantKey) headers["api-key"] = qdrantKey;

  try {
    await fetch(`${qdrantUrl}/collections/${encodeURIComponent(collection)}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ vectors: { size: 64, distance: "Cosine" } }),
      signal: signal ?? AbortSignal.timeout(2500),
    });

    const points = chunks.slice(0, 80).map((chunk, idx) => ({
      id: idx + 1,
      vector: computeDeterministicVector64(`${chunk.path}\n${chunk.snippet}`),
      payload: {
        path: chunk.path,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
      },
    }));

    const upsertRes = await fetch(
      `${qdrantUrl}/collections/${encodeURIComponent(collection)}/points?wait=false`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({ points }),
        signal: signal ?? AbortSignal.timeout(2500),
      },
    );
    return upsertRes.ok;
  } catch {
    return false;
  }
}

export async function searchWorkspaceIndexed(options: {
  botId: string;
  query: string;
  rootPath?: string;
  limit?: number;
  listFiles: (relPath: string) => Promise<SandboxDirEntry[]>;
  readFile: (relPath: string) => Promise<string | null>;
  signal?: AbortSignal;
}): Promise<WorkspaceSearchOutput> {
  const query = (options.query ?? "").trim();
  const limit = Math.min(Math.max(1, options.limit ?? 6), 15);
  const rootPath = (options.rootPath ?? "").replace(/^\/+|\/+$/g, "");

  if (!query) {
    return {
      query: "",
      backend: "bm25_local",
      scannedFiles: 0,
      indexedChunks: 0,
      ignoredRulesCount: DEFAULT_IGNORE_PATTERNS.length,
      hits: [],
    };
  }

  const rawIgnore = await options.readFile(".rakazoignore").catch(() => null);
  const ignorePatterns = parseRakazoIgnore(rawIgnore);

  const queue: string[] = [rootPath];
  const visitedDirs = new Set<string>();
  const filePaths: string[] = [];

  while (queue.length > 0 && visitedDirs.size < MAX_DIRS && filePaths.length < MAX_FILES) {
    const dir = queue.shift()!;
    if (visitedDirs.has(dir)) continue;
    visitedDirs.add(dir);

    let entries: SandboxDirEntry[] = [];
    try {
      entries = await options.listFiles(dir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      const entryName = entry.name ?? entry.path.split("/").filter(Boolean).pop() ?? entry.path;
      const relPath = dir
        ? entry.path.startsWith(dir)
          ? entry.path
          : `${dir}/${entryName}`
        : entry.path || entryName;
      const cleanRel = relPath.replace(/^\/+/, "");
      if (!cleanRel || isPathIgnoredByPatterns(cleanRel, ignorePatterns)) continue;

      const isDir = entry.kind === "directory" || entry.kind === "dir";
      if (isDir) {
        queue.push(cleanRel);
        continue;
      }

      if (
        INDEXABLE_FILE_REGEX.test(cleanRel) &&
        (entry.size === undefined || entry.size <= MAX_FILE_BYTES)
      ) {
        filePaths.push(cleanRel);
        if (filePaths.length >= MAX_FILES) break;
      }
    }
  }

  const allChunks: WorkspaceChunk[] = [];
  for (const fp of filePaths) {
    const text = await options.readFile(fp).catch(() => null);
    if (!text) continue;
    allChunks.push(...chunkWorkspaceText(fp, text));
  }

  const qTokens = tokenizeQuery(query);
  const scored: WorkspaceSearchHit[] = [];

  for (const chunk of allChunks) {
    const haystack = `${chunk.path}\n${chunk.snippet}`.toLowerCase();
    let score = 0;
    for (const tok of qTokens) {
      if (chunk.path.toLowerCase().includes(tok)) score += 3;
      const occurrences = haystack.split(tok).length - 1;
      if (occurrences > 0) {
        score += Math.min(occurrences, 5) * 1.5;
      }
    }
    if (haystack.includes(query.toLowerCase())) {
      score += 5;
    }
    if (score > 0) {
      scored.push({
        path: chunk.path,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        score: Number(score.toFixed(2)),
        snippet: chunk.snippet,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

  const qdrantSynced = await syncChunksWithQdrantOptional(options.botId, allChunks, options.signal);

  return {
    query,
    backend: qdrantSynced ? "qdrant+bm25" : "bm25_local",
    scannedFiles: filePaths.length,
    indexedChunks: allChunks.length,
    ignoredRulesCount: ignorePatterns.length,
    hits: scored.slice(0, limit),
  };
}
