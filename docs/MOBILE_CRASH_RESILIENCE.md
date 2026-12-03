# Résilience Anti-Crash Mobile & Web UI (`ErrorBoundary` + Garde DOM)

Ce document décrit l'architecture de résilience mise en place pour éliminer les **écrans noirs sur mobile** (notamment Android Chrome lors des tâches longues/complexes) remontés par la télémétrie Boîte Noire (`NotFoundError: Failed to execute 'removeChild' on 'Node'`).

---

## 1. Cause racine identifiée par la Boîte Noire (`rakazo-doctor.ts`)

1. **Conflit DOM Chrome Android Auto-Translate pendant le streaming :**
   - `apps/web/index.html` déclarait précédemment `lang="en"` sur une interface majoritairement francophone.
   - Sur mobile, la traduction automatique réécrivait des nœuds texte dans le DOM en temps réel pendant la réception des tokens React, provoquant `NotFoundError: removeChild`.
2. **Absence de pare-chocs React (`ErrorBoundary`) :**
   - En l'absence d'`ErrorBoundary` autour des messages et de l'application racine, toute erreur de rendu locale entraînait le démontage complet de l'arbre React (écran noir `#050506`).
3. **Surcharge AST Markdown & gros résultats MCP sur navigateur mobile :**
   - Re-parser un arbre Markdown complet de plus de `40 Ko` à chaque token reçu ou afficher d'un bloc des sorties d'outils de `> 24 Ko` pouvait figer ou saturer l'onglet mobile.

---

## 2. Architecture de protection en 4 couches (zéro impact fonctionnel)

| Couche | Fichier | Effet exact |
| :--- | :--- | :--- |
| **1. Garde racine HTML** | [apps/web/index.html](../apps/web/index.html) | Déclare `<html lang="fr" translate="no" class="notranslate">` et `<meta name="google" content="notranslate" />`. |
| **2. Pare-chocs React multi-niveaux** | [ResilientErrorBoundary.tsx](../apps/web/src/components/chat/ResilientErrorBoundary.tsx), [App.tsx](../apps/web/src/App.tsx), [Shell.tsx](../apps/web/src/pages/Shell.tsx) | Enveloppe l'app (`variant="app"`) **et** chaque message du fil (`variant="message"`). Inclut une **auto-récupération silencieuse (1 essai max)** sur erreur DOM transitoire (`removeChild`/`insertBefore`), un encart de repli lisible sans perte de contexte, et une remontée vers la Boîte Noire via `reportClientDiagnosticError` ([client-diagnostics.ts](../apps/web/src/lib/client-diagnostics.ts)). |
| **3. Streaming Markdown borné** | [markdown.web.tsx](../packages/chat-ui/src/markdown.web.tsx) | Ajoute `translate="no"` / `notranslate` et bascule automatiquement en mode texte léger si un message **en cours de streaming** dépasse `MAX_STREAMING_MARKDOWN_AST_CHARS` (`40 000` caractères), puis restitue le Markdown complet dès la fin du flux. |
| **4. Accordéons d'outils bornés** | [ToolActivityAccordion.tsx](../apps/web/src/components/chat/ToolActivityAccordion.tsx) | Plafonne l'affichage initial des sorties d'outils à `MAX_TOOL_ACCORDION_PREVIEW_CHARS` (`24 000` caractères) avec un bouton 1-clic **« Afficher tout »** pour déplier sans figer le téléphone. |

---

## 3. Validation automatisée

- Suite dédiée : [apps/web/src/pages/mobile-crash-resilience.test.tsx](../apps/web/src/pages/mobile-crash-resilience.test.tsx) (`5` tests couvrant la détection `removeChild`/`insertBefore`, la non-régression des modes `app`/`message` de `ResilientErrorBoundary`, le plafond streaming `40 Ko`, la troncature `24 Ko` de `ToolActivityAccordion` et les balises `index.html`).
