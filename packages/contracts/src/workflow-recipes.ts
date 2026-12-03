import * as z from "zod";
import { ExecutionModeSchema } from "./domain.js";

/**
 * Recettes YAML paramétrables & Commandes `/slash` 1-tap
 * (inspirées de Block/AAIF Goose `recipe/` + `recipe_deeplink.rs`).
 *
 * Permet aux utilisateurs (desktop et mobile) de lancer des workflows structurés
 * en tapant `/...` dans le compositeur, avec pré-remplissage des variables,
 * bascule automatique vers le mode recommandé (`plan` vs `act`) et import/export YAML sûr.
 */

export const WorkflowRecipeVariableSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_]+$/, "Clé variable alphanumérique uniquement"),
  label: z.string().trim().min(1).max(80),
  placeholder: z.string().max(160).optional(),
  required: z.boolean().default(false),
  defaultValue: z.string().max(240).optional(),
});
export type WorkflowRecipeVariable = z.infer<typeof WorkflowRecipeVariableSchema>;

export const WorkflowRecipeSchema = z.object({
  id: z.string().trim().min(1).max(64),
  slashCommand: z
    .string()
    .trim()
    .regex(/^\/[a-z0-9-]+$/, "Commande slash invalide (ex: /audit-seo)"),
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(240),
  recommendedMode: ExecutionModeSchema.default("plan"),
  variables: z.array(WorkflowRecipeVariableSchema).max(6).default([]),
  promptTemplate: z.string().trim().min(1).max(4000),
});
export type WorkflowRecipe = z.infer<typeof WorkflowRecipeSchema>;

export const SOVEREIGN_WORKFLOW_RECIPES: readonly WorkflowRecipe[] = [
  {
    id: "recipe-plan-arch",
    slashCommand: "/plan-arch",
    title: "Architecture & Plan sans risque",
    description:
      "Cartographie le projet (repo_map), analyse les dépendances et propose un plan sans modifier de fichier.",
    recommendedMode: "plan",
    variables: [
      {
        key: "objectif",
        label: "Objectif technique",
        placeholder: "Ex: Ajouter un export CSV sécurisé sans casser l'API",
        required: true,
      },
    ],
    promptTemplate:
      "En mode Plan (lecture seule stricte), utilise `repo_map` et `workspace_search` pour analyser l'architecture actuelle, puis propose un plan étape par étape (risques, fichiers impactés, tests à prévoir) pour : {{objectif}}",
  },
  {
    id: "recipe-review-diff",
    slashCommand: "/review-diff",
    title: "Revue de code & Sécurité",
    description:
      "Inspecte un dossier ou module et relève régressions, failles ou dettes sans rien modifier.",
    recommendedMode: "plan",
    variables: [
      {
        key: "perimetre",
        label: "Fichier ou dossier à auditer",
        placeholder: "Ex: packages/adapters/src/executor.ts",
        required: true,
      },
    ],
    promptTemplate:
      "Audite en lecture seule le périmètre `{{perimetre}}` (bugs logiques, sécurité/secrets, cas limites, performances et tests manquants). Cite les numéros de ligne exacts et ne modifie aucun fichier.",
  },
  {
    id: "recipe-fix-chirurgical",
    slashCommand: "/fix-chirurgical",
    title: "Correction chirurgicale + Vérification",
    description:
      "Corrige un bug ciblé via edit_file_patch (avec snapshot rollback) puis vérifie le résultat.",
    recommendedMode: "act",
    variables: [
      {
        key: "symptome",
        label: "Bug ou comportement observé",
        placeholder: "Ex: Erreur 400 quand le champ notes est vide",
        required: true,
      },
      {
        key: "fichier",
        label: "Fichier cible (optionnel)",
        placeholder: "Ex: src/routes/orders.ts",
        required: false,
      },
    ],
    promptTemplate:
      "Diagnostique et corrige chirurgicalement ce problème : {{symptome}}. Cible prioritaire : {{fichier}}. Utilise `read_file` avec `with_hashes: true` puis `edit_file_patch` (avec `verify: true` si JSON/JS) afin de conserver un snapshot de rollback propre.",
  },
  {
    id: "recipe-audit-seo",
    slashCommand: "/audit-seo",
    title: "Audit SEO Hors-Projet & Structure",
    description:
      "Analyse sémantique, intention SERP et concurrents sans consommer de quota projet.",
    recommendedMode: "plan",
    variables: [
      {
        key: "mot_cle",
        label: "Mot-clé ou thématique cible",
        placeholder: "Ex: conseil entreprise handicap lille",
        required: true,
      },
      {
        key: "url_cible",
        label: "Page ou domaine (optionnel)",
        placeholder: "Ex: https://floteuil.com",
        required: false,
      },
    ],
    promptTemplate:
      "Réalise un audit SEO strictement hors-projet (sans créer ni modifier de projet) pour l'intention « {{mot_cle}} » (cible : {{url_cible}}). Propose : structure H1-H3, requêtes associées, angles d'autorité E-E-A-T et quick wins prioritaires.",
  },
  {
    id: "recipe-cr-reunion",
    slashCommand: "/cr-reunion",
    title: "Compte-rendu & Plan d'action",
    description:
      "Transforme des notes brutes en compte-rendu structuré avec décisions et actions datées.",
    recommendedMode: "act",
    variables: [
      {
        key: "notes",
        label: "Notes ou points clés",
        placeholder: "Colle ici les points abordés ou le contexte",
        required: true,
      },
    ],
    promptTemplate:
      "Structure un compte-rendu clair et opérationnel à partir de ces éléments :\n\n{{notes}}\n\nFormat attendu : 1) Synthèse exécutive, 2) Décisions actées, 3) Tableau Actions (Responsable / Livrable / Échéance), 4) Points à valider.",
  },
];

export function matchWorkflowRecipes(
  recipes: readonly WorkflowRecipe[],
  query: string,
): WorkflowRecipe[] {
  const clean = (query ?? "").trim().toLowerCase().replace(/^\/+/, "");
  if (!clean) return [...recipes];
  return recipes.filter(
    (r) =>
      r.slashCommand.toLowerCase().includes(clean) ||
      r.title.toLowerCase().includes(clean) ||
      r.description.toLowerCase().includes(clean),
  );
}

export function renderWorkflowRecipePrompt(
  recipe: WorkflowRecipe,
  values: Record<string, string>,
): string {
  let rendered = recipe.promptTemplate;
  for (const variable of recipe.variables) {
    const val = (values[variable.key] ?? variable.defaultValue ?? "").trim();
    const safeVal = val || "(non précisé)";
    rendered = rendered.split(`{{${variable.key}}}`).join(safeVal);
  }
  return rendered.trim();
}

function unquoteYamlScalar(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Parseur YAML sûr et sans eval/tags pour `.rakazo/recipes/*.yaml`.
 * Supporte les clés scalaires (`id`, `slashCommand`, `title`, `description`, `recommendedMode`),
 * le bloc multiligne `promptTemplate: |`, et la liste simple `variables:`.
 */
export function parseWorkflowRecipeYaml(
  yamlText: string,
): { ok: true; recipe: WorkflowRecipe } | { ok: false; error: string } {
  const lines = (yamlText ?? "").replace(/\r\n/g, "\n").split("\n");
  const fields: Record<string, string> = {};
  const variables: WorkflowRecipeVariable[] = [];

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed === "---") {
      i += 1;
      continue;
    }

    if (/^variables\s*:\s*$/.test(trimmed)) {
      i += 1;
      let currentVar: Record<string, unknown> | null = null;
      while (i < lines.length) {
        const sub = lines[i]!;
        if (sub.trim() === "" || sub.trim().startsWith("#")) {
          i += 1;
          continue;
        }
        // Fin du bloc variables si plus d'indentation et pas `- `
        if (!sub.startsWith(" ") && !sub.startsWith("-")) {
          break;
        }
        const itemMatch = sub.match(/^\s*-\s*([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
        if (itemMatch) {
          if (currentVar) {
            const parsedVar = WorkflowRecipeVariableSchema.safeParse(currentVar);
            if (parsedVar.success) variables.push(parsedVar.data);
          }
          currentVar = {
            [itemMatch[1]!]: unquoteYamlScalar(itemMatch[2]!),
          };
          i += 1;
          continue;
        }
        const propMatch = sub.match(/^\s+([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
        if (propMatch && currentVar) {
          const k = propMatch[1]!;
          const vRaw = unquoteYamlScalar(propMatch[2]!);
          currentVar[k] = k === "required" ? vRaw.toLowerCase() === "true" : vRaw;
          i += 1;
          continue;
        }
        i += 1;
      }
      if (currentVar) {
        const parsedVar = WorkflowRecipeVariableSchema.safeParse(currentVar);
        if (parsedVar.success) variables.push(parsedVar.data);
      }
      continue;
    }

    const blockMatch = raw.match(/^([a-zA-Z0-9_]+)\s*:\s*\|\s*$/);
    if (blockMatch) {
      const key = blockMatch[1]!;
      i += 1;
      const bodyLines: string[] = [];
      let baseIndent: number | null = null;
      while (i < lines.length) {
        const bLine = lines[i]!;
        if (bLine.trim() === "") {
          bodyLines.push("");
          i += 1;
          continue;
        }
        const indentMatch = bLine.match(/^(\s+)/);
        if (!indentMatch) break;
        baseIndent ??= indentMatch[1]!.length;
        bodyLines.push(bLine.slice(Math.min(baseIndent, indentMatch[1]!.length)));
        i += 1;
      }
      fields[key] = bodyLines.join("\n").trim();
      continue;
    }

    const kvMatch = raw.match(/^([a-zA-Z0-9_]+)\s*:\s*(.+)$/);
    if (kvMatch) {
      fields[kvMatch[1]!] = unquoteYamlScalar(kvMatch[2]!);
    }
    i += 1;
  }

  const parsed = WorkflowRecipeSchema.safeParse({
    id: fields.id,
    slashCommand: fields.slashCommand,
    title: fields.title,
    description: fields.description,
    recommendedMode: fields.recommendedMode ?? "plan",
    variables,
    promptTemplate: fields.promptTemplate,
  });

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Recette YAML invalide.",
    };
  }
  return { ok: true, recipe: parsed.data };
}

export function serializeWorkflowRecipeYaml(recipe: WorkflowRecipe): string {
  const esc = (s: string) => JSON.stringify(s);
  const lines: string[] = [
    `id: ${esc(recipe.id)}`,
    `slashCommand: ${esc(recipe.slashCommand)}`,
    `title: ${esc(recipe.title)}`,
    `description: ${esc(recipe.description)}`,
    `recommendedMode: ${recipe.recommendedMode}`,
  ];
  if (recipe.variables.length > 0) {
    lines.push("variables:");
    for (const v of recipe.variables) {
      lines.push(`  - key: ${v.key}`);
      lines.push(`    label: ${esc(v.label)}`);
      if (v.placeholder) lines.push(`    placeholder: ${esc(v.placeholder)}`);
      lines.push(`    required: ${v.required ? "true" : "false"}`);
    }
  }
  lines.push("promptTemplate: |");
  for (const pLine of recipe.promptTemplate.split("\n")) {
    lines.push(`  ${pLine}`);
  }
  return `${lines.join("\n")}\n`;
}
