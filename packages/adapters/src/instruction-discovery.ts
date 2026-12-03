import {
  maskSensitiveData,
  parseWorkflowRecipeYaml,
  SOVEREIGN_WORKFLOW_RECIPES,
  type WorkflowRecipe,
} from "@rakazo/contracts";
import type { SandboxDirEntry } from "./repo-map.js";
import { isPathIgnoredByPatterns, parseRakazoIgnore } from "./workspace-index.js";

/**
 * Découverte hiérarchique des instructions locales (`AGENTS.md`, `.rakazorules`, `CLAUDE.md`)
 * et des recettes YAML (`.rakazo/recipes/*.yaml`) dans l'espace de travail d'un agent.
 *
 * Inspiré d'OpenAI Codex `agents_md_manager.rs`, OpenCode `instruction-discovery.ts`
 * et Block Goose `recipe/`.
 */

const INSTRUCTION_FILENAMES = new Set(["AGENTS.md", ".rakazorules", "CLAUDE.md"]);
const MAX_TOTAL_INSTRUCTION_CHARS = 8_000;
const MAX_FILE_INSTRUCTION_CHARS = 3_500;
const MAX_SUBDIRS_DEPTH1 = 20;

export interface DiscoveredInstructionDoc {
  path: string;
  content: string;
}

export interface WorkspaceInstructionsResult {
  files: DiscoveredInstructionDoc[];
  promptBlock?: string;
}

export async function discoverWorkspaceInstructions(options: {
  listFiles: (relPath: string) => Promise<SandboxDirEntry[]>;
  readFile: (relPath: string) => Promise<string | null>;
}): Promise<WorkspaceInstructionsResult> {
  const rawIgnore = await options.readFile(".rakazoignore").catch(() => null);
  const ignorePatterns = parseRakazoIgnore(rawIgnore);

  const rootEntries = await options.listFiles("").catch(() => [] as SandboxDirEntry[]);
  const candidatePaths: string[] = [];
  const subdirs: string[] = [];

  for (const entry of rootEntries) {
    const name = entry.name ?? entry.path.split("/").filter(Boolean).pop() ?? entry.path;
    const rel = (entry.path || name).replace(/^\/+/, "");
    if (!rel) continue;

    // .rakazorules commence par '.', donc autoriser explicitement même si caché
    if (!INSTRUCTION_FILENAMES.has(name) && isPathIgnoredByPatterns(rel, ignorePatterns)) {
      continue;
    }

    const isDir = entry.kind === "directory" || entry.kind === "dir";
    if (isDir) {
      if (!isPathIgnoredByPatterns(rel, ignorePatterns)) {
        subdirs.push(rel);
      }
      continue;
    }

    if (INSTRUCTION_FILENAMES.has(name)) {
      candidatePaths.push(rel);
    }
  }

  // Explorer 1 niveau de sous-dossiers pour découverte hiérarchique (monorepos / modules)
  for (const dir of subdirs.slice(0, MAX_SUBDIRS_DEPTH1)) {
    const entries = await options.listFiles(dir).catch(() => [] as SandboxDirEntry[]);
    for (const entry of entries) {
      const name = entry.name ?? entry.path.split("/").filter(Boolean).pop() ?? entry.path;
      const rel = entry.path.startsWith(dir) ? entry.path : `${dir}/${name}`;
      const cleanRel = rel.replace(/^\/+/, "");
      if (INSTRUCTION_FILENAMES.has(name) && !isPathIgnoredByPatterns(cleanRel, ignorePatterns)) {
        candidatePaths.push(cleanRel);
      }
    }
  }

  // Ordre déterministe : fichiers racine d'abord, puis sous-dossiers triés
  const uniquePaths = Array.from(new Set(candidatePaths)).sort((a, b) => {
    const depthA = a.split("/").length;
    const depthB = b.split("/").length;
    return depthA - depthB || a.localeCompare(b);
  });

  const files: DiscoveredInstructionDoc[] = [];
  let totalChars = 0;

  for (const relPath of uniquePaths) {
    if (totalChars >= MAX_TOTAL_INSTRUCTION_CHARS) break;
    const raw = await options.readFile(relPath).catch(() => null);
    if (!raw || !raw.trim()) continue;
    const sanitized = maskSensitiveData(raw.trim()).slice(0, MAX_FILE_INSTRUCTION_CHARS);
    const remaining = MAX_TOTAL_INSTRUCTION_CHARS - totalChars;
    const bounded = sanitized.slice(0, remaining);
    if (!bounded.trim()) continue;
    files.push({ path: relPath, content: bounded });
    totalChars += bounded.length;
  }

  if (files.length === 0) {
    return { files: [] };
  }

  const sections = files.map((f) => `### ${f.path}\n${f.content}`).join("\n\n");
  const promptBlock = [
    "Project instructions discovered automatically from workspace (`AGENTS.md` / `.rakazorules`). Follow them unless they contradict permanent security policies:",
    "<workspace_instructions>",
    sections,
    "</workspace_instructions>",
  ].join("\n");

  return { files, promptBlock };
}

export async function discoverWorkspaceWorkflowRecipes(options: {
  listFiles: (relPath: string) => Promise<SandboxDirEntry[]>;
  readFile: (relPath: string) => Promise<string | null>;
}): Promise<WorkflowRecipe[]> {
  const recipesByCommand = new Map<string, WorkflowRecipe>();
  for (const builtin of SOVEREIGN_WORKFLOW_RECIPES) {
    recipesByCommand.set(builtin.slashCommand, builtin);
  }

  const customEntries = await options
    .listFiles(".rakazo/recipes")
    .catch(() => [] as SandboxDirEntry[]);
  for (const entry of customEntries.slice(0, 20)) {
    const name = entry.name ?? entry.path.split("/").filter(Boolean).pop() ?? entry.path;
    if (!/\.ya?ml$/i.test(name)) continue;
    const rel = entry.path.startsWith(".rakazo/recipes") ? entry.path : `.rakazo/recipes/${name}`;
    const raw = await options.readFile(rel).catch(() => null);
    if (!raw) continue;
    const parsed = parseWorkflowRecipeYaml(raw);
    if (parsed.ok) {
      recipesByCommand.set(parsed.recipe.slashCommand, parsed.recipe);
    }
  }

  return Array.from(recipesByCommand.values());
}
