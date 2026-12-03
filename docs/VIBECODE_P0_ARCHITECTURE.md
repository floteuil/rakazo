# Rakazo VibeCode P0 — Architecture Opérationnelle

Ce document détaille les trois fondations d'ingénierie **VibeCode P0** intégrées dans Rakazo pour transformer l'agent en véritable environnement d'exécution autonome sûr, précis et réversible — tout en conservant strictement la compatibilité des 19 connecteurs souverains (96 outils), les 3 538 compétences, le routage gratuit OmniRoute (`$0.0000`) et le sélecteur dynamique OpenRouter.

---

## P0-A — Mode Opératoire `Plan (Lecture seule)` ↔ `Act (Exécution)` & `ExecPolicy`

- **Contrat Domaine** (`packages/contracts/src/domain.ts`) :
  - `ExecutionModeSchema`: `"act" | "plan"` (`"act"` par défaut via `resolveBotExecutionMode`, rétrocompatible avec tous les agents existants).
- **Moteur de Politiques (`packages/contracts/src/exec-policy.ts`)** :
  - `evaluateShellExecPolicy(command, executionMode)` :
    - **Blocages permanents (Act & Plan)** : `rm -rf /`, `mkfs`/`fdisk`/`dd of=/dev/...`, `curl|wget | sh`, `sudo`/`su`/`doas`, `shutdown`/`iptables -F`, dump `.env` / `.ssh` / `printenv`.
    - **Mode `Plan` (lecture seule stricte)** : interdit également les redirections (`>`, `>>`, `tee`), les mutations FS (`rm`, `mv`, `cp`, `mkdir`, `touch`, `chmod`), les éditions en place (`sed -i`, `perl -i`), les écritures Git (`commit`, `push`, `reset`, `checkout`), les installations de paquets (`npm/pnpm install`) et l'exécution de scripts inline (`python -c`, `node -e`).
  - `evaluateToolExecutionPolicy(toolName, args, executionMode, isReadOnlyFn)` : verrouille tout appel non-lecture-seule dans `executor.ts` (`rawApplyTool`), complété par `filterToolsForBot(..., executionMode)` qui retire les outils mutateurs de la fenêtre outils exposée au modèle en mode `Plan`.
- **Interface Utilisateur (`apps/web/src/pages/Shell.tsx`)** :
  - Sélecteur 1-clic `[ ⚡ Act | 🛡️ Plan ]` directement au-dessus du compositeur de discussion (`rpc.bots.update`), synchronisé avec les paramètres de l'agent.

---

## P0-B — Cartographie `repo_map`, Édition Chirurgicale `edit_file_patch`, Snapshots & Rollback 1-Clic

- **Cartographie Token-Bornée (`packages/adapters/src/repo-map.ts` — outil `repo_map`)** :
  - Parcourt l'espace de travail du bot (`listFiles` + `readFile`), extrait les signatures exportées et symboles principaux (TypeScript/JavaScript, Python, Rust, Go, PHP, Prisma, Markdown), classe par centralité et `focusPaths`, et borne strictement le résultat à `maxTokens` (`1 500` par défaut, max `4 000`) en ignorant `node_modules`, `.git` et `.env`.
- **Édition Chirurgicale (`packages/contracts/src/file-patch.ts` — outil `edit_file_patch` & `read_file(with_hashes: true)`)** :
  - **`read_file` avec `with_hashes: true`** : préfixe chaque ligne par `<ligne>#<hash4> | <contenu>` (condensat FNV-1a 16 bits).
  - **`edit_file_patch`** : supporte les blocs `<<<<<<< SEARCH ... ======= ... >>>>>>> REPLACE` (avec tolérance d'indentation inspirée de `RelativeIndenter` d'Aider tout en préservant l'indentation cible exacte) **et** les opérations ancrées `{ startAnchor, endAnchor?, replace }` vérifiant l'intégrité du hash avant écriture (rejet déterministe en cas de dérive du fichier).
- **Snapshots Pré-Édition, Diffs Myers & Rollback (`executor.ts`, `router.ts`, `FileDiffCard.tsx`)** :
  - Avant toute écriture/patch non-interne (`write_file` ou `edit_file_patch`), l'état précédent (ou `createdNew: true`) est sauvegardé dans `.rakazo/snapshots/<runId>/...json`.
  - Un bloc structuré `file_diff` (`computeCompactLineDiff`) est publié dans le fil (`FileDiffCard`) avec compteurs `+N / -M` et bouton **"Annuler ce changement"**.
  - L'endpoint authentifié `threads.rollbackFile` restaure les octets exacts (ou supprime le fichier nouvellement créé via `rm -f --` sans interpolation shell) et marque le bloc `rolledBack: true` en temps réel via `thread.message.updated`.

---

## P0-C — `CodeMode` Isolé (`code_mode_run`)

- **Orchestrateur Multi-Outils (`packages/adapters/src/code-mode.ts` — outil `code_mode_run`)** :
  - Exécute des scripts JS asynchrones dans un contexte `node:vm` durci (`Object.create(null)`, `codeGeneration: { strings: false, wasm: false }`, aucune exposition de `process`, `require`, `eval`, `Function`, `globalThis`, `Reflect`, `Proxy`, `__proto__`, `.constructor`).
  - Expose uniquement les outils autorisés pour le bot courant (`tools.<name>(args)` et `callTool(name, args)`), avec clonage JSON profond, plafond strict d'appels (`maxCalls = 20`), et timeout borné (`20 000 ms`).
  - Chaque appel interne transite intégralement par `applyTool` (permissions MCP, `Plan/Act`, `ExecPolicy`, journaux `ExternalEffect`, et masquage des secrets).
