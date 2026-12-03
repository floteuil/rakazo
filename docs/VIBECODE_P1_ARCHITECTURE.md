# Rakazo VibeCode P1 — Gouvernance Composable, Indexation `.rakazoignore` & Audit Mémoire

Le lot **VibeCode P1** complète le socle P0 (`Plan/Act`, `ExecPolicy`, `edit_file_patch`, `repo_map`, `CodeMode`, Rollback 1-clic) avec trois nouvelles couches d'ingénierie orientées sécurité active, qualité mémoire et recherche rapide — à **0,00 €** de coût supplémentaire.

---

## P1-A — Moteur de Gouvernance Composable (`ToolInspectionManager` & Règles Wildcard)

- **Contrats & Pipeline (`packages/contracts/src/permission-rules.ts`)** :
  - `PermissionRuleSchema` (`toolPattern` glob wildcard ex. `github_*`, `odoo_*`, `shell` ; `argPattern` optionnel ex. `pnpm test*`, `src/**` ; effet `allow | ask | deny` ; portée `bot | thread`).
  - `evaluateToolPermissionPipeline` évalue dans l'ordre strict :
    1. **Politique permanente `ExecPolicy` + Mode `Plan`** (`plan_mode` / `exec_policy`) — non contournable même avec une règle permissive `*`.
    2. **Préférences utilisateur** (`declinedTools`, `handledByPersonTools`).
    3. **Règles Wildcard (`PermissionRule[]`)** (`deny` > `ask` > `allow` ; portée `thread` > `bot`).
    4. **Garde Codex `isBannedAutoApproveTarget`** : interdit qu'un wildcard `allow` n'auto-approuve silencieusement `bash -c`, `python -c`, `node -e`, `rm`, `chmod`, `git push`, `npm publish`, `curl`/`wget` ou les outils destructeurs (`CRITICAL_CLOSED_TOOLS`).
    5. **Règles historiques `requireApprovalTools` & `StandingRule[]`** (`threadId` / `agentId`).
- **API & Web UI** :
  - Endpoints authentifiés `bots.addPermissionRule` et `bots.removePermissionRule` (`apps/api/src/router.ts`).
  - Panneau **« Règles d'exécution & Permissions (Wildcard) »** dans les paramètres de l'agent ([BotGovernancePanels.tsx](file:///Users/floteuilteletravail/.gemini/antigravity/scratch/rakazo_app/apps/web/src/components/chat/BotGovernancePanels.tsx)).

---

## P1-B — `.rakazoignore`, Recherche Sémantique Espace de Travail (`workspace_search` / Qdrant + BM25) & Journal `MemoryDecisions`

- **Filtrage `.rakazoignore` (`packages/adapters/src/workspace-index.ts`, `repo-map.ts`)** :
  - Exclut systématiquement `.env*`, `*.pem`, `*.key`, `node_modules`, `.git`, `.rakazo`, `dist`, `*.lock`, ainsi que tous les motifs personnalisés définis dans `.rakazoignore` à la racine du workspace.
- **Outil `workspace_search` (`vibeCodeP1AgentTools`)** :
  - Découpe les fichiers sources en chunks avec numéros de ligne exacts (`startLine`–`endLine`).
  - Classe par score BM25 local déterministe ($0,00 $) et synchronise automatiquement vers **Qdrant** (`QDRANT_URL`, vecteurs 64D) lorsque le service est configuré, avec repli transparent vers le moteur local.
- **Audit Mémoire & Anti-Doublon (`packages/contracts/src/memory-decisions.ts`, `memory-context.ts`)** :
  - Détecte automatiquement les doublons exacts ou quasi-identiques avant d'écrire dans `MEMORY.md` (`duplicate_skipped`).
  - Enregistre chaque décision (`accepted`, `duplicate_skipped`, `secret_rejected`, `safety_rejected`, `evicted_lru`) sous forme assainie dans `.rakazo/memory-decisions.json` (totalement isolé de `<durable_memory>`).
  - Consultable par l'agent (`memory_decisions`) et par l'utilisateur via l'endpoint `bots.memoryDecisions` et le **« Journal d'audit Mémoire »** dans l'interface Web.

---

## P1-C — Auto-Vérification Syntaxique Post-Patch (`edit_file_patch` avec `verify: true`)

- Permet à l'agent de passer `verify: true` lors d'un `edit_file_patch` sur fichiers `.json` (`JSON.parse`) ou `.js`/`.mjs`/`.cjs` (`node --check` dans le bac à sable) afin de recevoir immédiatement d'éventuels diagnostics syntaxiques dans le même tour d'outil.
