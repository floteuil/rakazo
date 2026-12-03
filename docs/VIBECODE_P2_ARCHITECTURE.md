# Rakazo VibeCode P2 — Recettes YAML `/slash`, Découverte `AGENTS.md` & Passerelle ACP/A2A

Le lot **VibeCode P2** complète les fondations P0 et P1 en apportant la productivité instantanée mobile/desktop (commandes `/slash` et recettes YAML), le contexte projet hiérarchique automatique (`AGENTS.md` / `.rakazorules`), et l'interopérabilité contrôlée avec d'autres agents ACP/A2A.

---

## P2-A — Recettes YAML Paramétrables & Commandes `/slash` 1-Tap

- **Contrats & Parseur Sûr (`packages/contracts/src/workflow-recipes.ts`)** :
  - 5 recettes souveraines intégrées (`SOVEREIGN_WORKFLOW_RECIPES`) :
    - `/plan-arch` *(Mode Plan)* : Cartographie `repo_map` + plan architectural sans risque.
    - `/review-diff` *(Mode Plan)* : Revue code & sécurité en lecture seule.
    - `/fix-chirurgical` *(Mode Act)* : Patch chirurgical `edit_file_patch` avec `verify: true` et snapshot rollback.
    - `/audit-seo` *(Mode Plan)* : Audit sémantique et SERP strictement hors-projet.
    - `/cr-reunion` *(Mode Act)* : Transformation structurée de notes en compte-rendu d'actions.
  - **`parseWorkflowRecipeYaml` / `serializeWorkflowRecipeYaml`** : parseur déterministe sans `eval` ni tags YAML arbitraires permettant à chaque workspace de définir des recettes personnalisées dans `.rakazo/recipes/*.yaml`.
- **Interface Compositeur (`apps/web/src/components/chat/SlashRecipePopover.tsx`, `Shell.tsx`)** :
  - Déclenchement en tapant `/` ou en touchant le bouton `/` à côté de `+`.
  - Mini-formulaire guidé sur mobile/desktop, substitution `{{variable}}`, et bascule automatique vers le mode `Plan` ou `Act` recommandé par la recette.

---

## P2-B — Découverte Hiérarchique `AGENTS.md` / `.rakazorules`

- **Module (`packages/adapters/src/instruction-discovery.ts`)** :
  - Découvre automatiquement `AGENTS.md`, `.rakazorules` et `CLAUDE.md` à la racine et dans les sous-dossiers (niveau 1) du workspace du bot, en respectant `.rakazoignore` et sans ajouter le moindre token lorsque le workspace n'en contient pas.
  - Masque tout secret potentiel (`maskSensitiveData`), borne l'injection totale à `8 000` caractères max, et l'injecte en **Bloc B** (`<workspace_instructions>`) sans jamais invalider le KV prefix cache du Bloc A.
  - Également inspectable à la demande via l'outil `discover_instructions`.

---

## P2-C — Passerelle Multi-Backend ACP / A2A (`AgentCard` & `invokeAcpExternalAgent`)

- **Contrats & Anti-SSRF (`packages/contracts/src/acp-protocol.ts`)** :
  - `buildRakazoA2AAgentCard` : carte A2A `a2a/1.0` décrivant les capacités publiques de l'instance (derrière session authentifiée `rpc.a2a.agentCard`, aucune fuite non authentifiée).
  - `validateAcpEndpointUrl` : verrouille les appels sortants sur `RAKAZO_ACP_ALLOWLIST` (**fail-closed** par défaut si vide), exige HTTPS hors loopback explicite, et bloque IPs privées et métadonnées cloud (`169.254.169.254`).
- **Exécution (`packages/adapters/src/acp-gateway.ts`, `invoke_acp_agent` & `rpc.a2a.invokeExternal`)** :
  - Masquage systématique des secrets dans les requêtes sortantes et les réponses, délai borné (25s), et blocage automatique en mode `Plan`.
