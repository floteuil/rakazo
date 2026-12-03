import { isPathIgnoredByPatterns, parseRakazoIgnore } from "./workspace-index.js";

export interface SandboxDirEntry {
  path: string;
  name?: string;
  kind?: "file" | "directory" | string;
  size?: number;
}

export interface BuildRepoMapOptions {
  listFiles: (relPath: string) => Promise<SandboxDirEntry[]>;
  readFile: (relPath: string) => Promise<string | null>;
  rootPath?: string;
  focusPaths?: readonly string[];
  maxTokens?: number;
}

export interface RepoMapEntry {
  path: string;
  score: number;
  symbols: string[];
}

export interface RepoMapOutput {
  rootPath: string;
  scannedFiles: number;
  includedFiles: number;
  estimatedTokens: number;
  map: string;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".rakazo",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  "target",
  "__pycache__",
  ".venv",
  "venv",
]);

const CODE_FILE_EXT_REGEX =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|php|astro|vue|svelte|sql|prisma|md)$/i;

const MAX_DIRS_TO_WALK = 60;
const MAX_FILES_TO_READ = 90;
const MAX_BYTES_PER_FILE = 40_000;

function extractFileSymbols(path: string, content: string): string[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const symbols: string[] = [];
  const isMarkdown = path.toLowerCase().endsWith(".md");

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (isMarkdown) {
      const hm = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (hm) {
        symbols.push(`L${i + 1}: ${hm[1]} ${hm[2]!.slice(0, 70)}`);
      }
      continue;
    }

    // TypeScript / JavaScript / Rust / Python / Go / PHP top-level & exported signatures
    if (
      /^(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const)\s+[A-Za-z0-9_$]+)/.test(
        trimmed,
      ) ||
      /^(?:async\s+)?(?:function|class)\s+[A-Za-z0-9_$]+/.test(trimmed) ||
      /^(?:pub\s+(?:async\s+)?)?(?:fn|struct|enum|trait|impl)\s+[A-Za-z0-9_<>]+/.test(trimmed) ||
      /^(?:async\s+)?def\s+[A-Za-z0-9_]+\s*\(|^class\s+[A-Za-z0-9_]+/.test(trimmed) ||
      /^func\s+(?:\([^)]+\)\s*)?[A-Za-z0-9_]+\s*\(|^type\s+[A-Za-z0-9_]+\s+(?:struct|interface)/.test(
        trimmed,
      ) ||
      /^(?:model|enum)\s+[A-Za-z0-9_]+\s*\{/.test(trimmed)
    ) {
      const compact = trimmed.replace(/\{.*$/, "").trim().slice(0, 96);
      symbols.push(`L${i + 1}: ${compact}`);
      if (symbols.length >= 24) break;
    }
  }

  return symbols;
}

function extractSymbolNames(symbols: readonly string[]): string[] {
  const names: string[] = [];
  for (const s of symbols) {
    const m = s.match(
      /(?:function|class|interface|type|enum|const|fn|struct|trait|def|func|model)\s+([A-Za-z0-9_$]{3,})/,
    );
    if (m?.[1]) names.push(m[1]);
  }
  return names;
}

/**
 * Construit une cartographie compacte des fichiers et symboles d'un espace de travail
 * (inspirée d'Aider `repomap.py`), bornée en tokens pour explorer un dépôt sans lire
 * des dizaines de fichiers complets.
 */
export async function buildWorkspaceRepoMap(options: BuildRepoMapOptions): Promise<RepoMapOutput> {
  const rootPath = (options.rootPath ?? "").replace(/^\/+|\/+$/g, "");
  const maxTokens = Math.min(Math.max(300, options.maxTokens ?? 1500), 4000);
  const maxChars = maxTokens * 4;
  const focusSet = new Set((options.focusPaths ?? []).map((p) => p.replace(/^\.\//, "")));

  const rawIgnore = await options.readFile(".rakazoignore").catch(() => null);
  const ignorePatterns = parseRakazoIgnore(rawIgnore);

  const queue: string[] = [rootPath];
  const visitedDirs = new Set<string>();
  const filePaths: string[] = [];

  while (
    queue.length > 0 &&
    visitedDirs.size < MAX_DIRS_TO_WALK &&
    filePaths.length < MAX_FILES_TO_READ
  ) {
    const currentDir = queue.shift()!;
    if (visitedDirs.has(currentDir)) continue;
    visitedDirs.add(currentDir);

    let entries: SandboxDirEntry[] = [];
    try {
      entries = await options.listFiles(currentDir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      const entryName = entry.name ?? entry.path.split("/").filter(Boolean).pop() ?? entry.path;
      if (!entryName || SKIP_DIRS.has(entryName)) continue;
      if (entryName.startsWith(".") && entryName !== ".rakazo") {
        // Autoriser fichiers config racine utiles uniquement si non cachés sensibles
        if (entryName.startsWith(".env")) continue;
      }

      const relPath = currentDir
        ? entry.path.startsWith(currentDir)
          ? entry.path
          : `${currentDir}/${entryName}`
        : entry.path || entryName;
      const cleanRel = relPath.replace(/^\/+/, "");
      if (isPathIgnoredByPatterns(cleanRel, ignorePatterns)) continue;

      const isDir = entry.kind === "directory" || entry.kind === "dir";
      if (isDir) {
        if (!SKIP_DIRS.has(entryName)) queue.push(cleanRel);
        continue;
      }

      if (
        CODE_FILE_EXT_REGEX.test(cleanRel) &&
        (entry.size === undefined || entry.size <= MAX_BYTES_PER_FILE)
      ) {
        filePaths.push(cleanRel);
        if (filePaths.length >= MAX_FILES_TO_READ) break;
      }
    }
  }

  const parsedFiles: Array<{ path: string; content: string; symbols: string[]; names: string[] }> =
    [];
  for (const fp of filePaths) {
    const content = await options.readFile(fp).catch(() => null);
    if (!content) continue;
    const symbols = extractFileSymbols(fp, content);
    parsedFiles.push({
      path: fp,
      content,
      symbols,
      names: extractSymbolNames(symbols),
    });
  }

  // Classement léger par centralité (références croisées entre fichiers + focusPaths)
  const entries: RepoMapEntry[] = parsedFiles.map((file) => {
    let score = focusSet.has(file.path) ? 50 : 1;
    score += Math.min(file.symbols.length, 12) * 0.5;
    for (const sym of file.names) {
      for (const other of parsedFiles) {
        if (other.path !== file.path && other.content.includes(sym)) {
          score += 2;
        }
      }
    }
    return { path: file.path, score, symbols: file.symbols };
  });

  entries.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

  const lines: string[] = [
    `# RepoMap (${parsedFiles.length} fichiers scannés, triés par centralité)`,
  ];
  let totalChars = lines[0]!.length;
  let includedFiles = 0;

  for (const item of entries) {
    const blockLines =
      item.symbols.length > 0
        ? [`\n## ${item.path}`, ...item.symbols.map((s) => `  ${s}`)]
        : [`\n## ${item.path} (aucun symbole top-level)`];
    const block = blockLines.join("\n");
    if (totalChars + block.length > maxChars && includedFiles > 0) {
      lines.push(
        `\n… [${entries.length - includedFiles} autres fichiers omis pour sobriété tokens]`,
      );
      break;
    }
    lines.push(block);
    totalChars += block.length;
    includedFiles += 1;
  }

  const map = lines.join("\n");
  return {
    rootPath: rootPath || ".",
    scannedFiles: parsedFiles.length,
    includedFiles,
    estimatedTokens: Math.ceil(map.length / 4),
    map,
  };
}
