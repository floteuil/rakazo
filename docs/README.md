# Documentation Rakazo — Hub Central

Bienvenue dans l'index documentaire officiel du monorepo **Rakazo** (Web React 19, Electron Desktop, Expo Mobile, API Hono/oRPC, PostgreSQL/Prisma, Graphile Worker et Gateway IA bi-piste).

---

## 1. Démarrage & Exploitation Production

| Guide | Objectif |
| :--- | :--- |
| [README Principal](../README.md) | Présentation produit, stack technique, démarrage rapide local et matrice de tests |
| [CHANGELOG](../CHANGELOG.md) | Journal structuré des évolutions et jalons fonctionnels |
| [Guide Self-Hosting](./self-host.md) | Déploiement complet, sauvegardes, mise à niveau et configuration PostgreSQL/Docker |
| [Taxonomie des Variables d'Environnement](./ENVIRONMENT_SETUP.md) | Référence des 54+ variables d'environnement (Auth, Chiffrement, OmniRoute, OpenRouter, MCP, Sandbox) |
| [Runbook OmniRoute Coolify & Docker](./OMNIROUTE_DEPLOYMENT.md) | Déploiement et politique stricte `$0.00` sur OmniRoute v3.8.51 |
| [Runtime Ordinateur & Sandboxes](./computer-runtime.md) | Architecture Docker, E2B, Daytona et navigateur distant |
| [Sortie & Build Mobile](./mobile-release.md) | Compilation et distribution iOS/Android Expo |
| [Notes de Performance](./performance.md) | Optimisation KV Prefix Cache, découpage Rollup et latence runtime |
| [Résilience Anti-Crash Mobile & UI](./MOBILE_CRASH_RESILIENCE.md) | Pare-chocs `ResilientErrorBoundary`, protection `notranslate`, streaming >40 Ko & sorties outils |

---

## 2. Architecture Rakazo VibeCode (Lots P0 → P3)

| Lot | Fonctionnalités Clés | Documentation |
| :--- | :--- | :--- |
| **Lot P0** | Mode `Plan` (lecture seule) ↔ `Act`, `ExecPolicy`, `repo_map`, `edit_file_patch`, snapshots + rollback 1-clic (`threads.rollbackFile`), `CodeMode` isolé `node:vm` | [VIBECODE_P0_ARCHITECTURE.md](./VIBECODE_P0_ARCHITECTURE.md) |
| **Lot P1** | `ToolInspectionManager` & règles wildcard glob, `.rakazoignore`, `workspace_search` (BM25 + Qdrant), audit `MemoryDecisions` & vérification post-patch `verify: true` | [VIBECODE_P1_ARCHITECTURE.md](./VIBECODE_P1_ARCHITECTURE.md) |
| **Lot P2** | Commandes `/slash` & recettes YAML (`.rakazo/recipes/*.yaml`), découverte hiérarchique `AGENTS.md` / `.rakazorules`, passerelle ACP/A2A (`a2a.agentCard`, `invoke_acp_agent`) | [VIBECODE_P2_ARCHITECTURE.md](./VIBECODE_P2_ARCHITECTURE.md) |
| **Lot P3** | Webhooks entrants signés HMAC-SHA256 & anti-replay (`POST /api/webhooks/trigger/:botId`) + banc d'essai comparatif **Prompt Arena A/B** (`prompts.arena`) | [VIBECODE_P3_ARCHITECTURE.md](./VIBECODE_P3_ARCHITECTURE.md) |

---

## 3. Inférence, Compétences & Gouvernance Agent

- **Bi-Piste IA & OpenRouter Dynamique** : [OPENROUTER_DYNAMIC_MODELS.md](./OPENROUTER_DYNAMIC_MODELS.md) — Piste gratuite OmniRoute (`$0.0000` vérifié) + sélection dynamique par agent sur OpenRouter (`openai/gpt-oss-120b`, `deepseek/deepseek-v4.1-flash-1017` ou tout slug personnalisé) avec parité complète des optimisations de tokens.
- **Constitution des Agents Autonomes** : [AGENTS.md](../AGENTS.md) — Règles de souveraineté, sécurité anti-exfiltration et méthodologie d'exécution des agents.
- **Blueprint Maître d'Architecture** : [RAKAZO_MASTER_BLUEPRINT_CURRENT.md](../RAKAZO_MASTER_BLUEPRINT_CURRENT.md) — Cartographie complète des 19 connecteurs MCP (`96` outils), 3 538 compétences sharded `.json.gz` et pipelines d'inférence.
- **Innovations `n8n-io/nod`** : [NOD_ARCHITECTURE_INNOVATIONS.md](./NOD_ARCHITECTURE_INNOVATIONS.md) — Enveloppes `<untrusted_tool_result>`, délestage workspace sans perte (`> 16 Ko`), Cold-Cache tool pruning, Learned Skills & Quiet Hours.

---

## 4. Sécurité, Auto-Diagnostic & Batterie de Certification

- **Périmètre Invisible & Anti-Emballement** : [TESTING_AND_ANTI_RUNAWAY_CERTIFICATION.md](./TESTING_AND_ANTI_RUNAWAY_CERTIFICATION.md) — `AuthIntrusionShield`, blocage IP anti-brute-force, séparation strictement non-HDS Windmill Proxy, bornes de subagents et budgets mémoire.
- **Commandes de vérification rapide** :
  ```bash
  pnpm doctor            # Diagnostic 10 sondes + Dossier Forensique IA ($0.00)
  pnpm verify:sanctuary  # Certification complète du Sanctuaire & Anti-Runaway
  pnpm check && pnpm build
  pnpm test
  ```
