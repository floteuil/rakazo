# Rakazo VibeCode P3 — Webhooks Entrants Signés HMAC & Banc d'Essai « Prompt Arena »

Le lot **VibeCode P3** achève la transformation de Rakazo en plateforme d'agents autonomes pilotables de bout en bout tout en garantissant la maîtrise stricte de la qualité des prompts et de la sécurité cryptographique.

---

## P3-A — Webhooks Entrants Signés HMAC-SHA256 & Anti-Replay (`POST /api/webhooks/trigger/:botId`)

Permet à des orchestrateurs externes (**n8n**, **Windmill**, **GitHub Actions**, **WordPress**, ou tout service tiers) de réveiller un agent Rakazo par une requête HTTP signée, **sans jamais exposer de cookie de session ni affaiblir le périmètre `AuthIntrusionShield`**.

### Architecture Cryptographique & Isolation

- **Stockage chiffré des secrets (`EncryptedSecretStore`)** :
  - Chaque clé webhook générée (`rk_whk_<64 hex>`) est chiffrée en **AES-256-GCM** dans la table PostgreSQL `Secret` (`apps/api/src/router.ts`).
  - Seul l'identifiant du secret (`secretId`), le préfixe d'affichage tronqué (`rk_whk_...`), la limite de débit (`rateLimitPerMinute`, défaut `15/min`), `defaultMode` (`plan` ou `act`) et la liste blanche optionnelle `allowedSources` sont conservés dans `bot.metadata.inboundWebhook`.
  - Le secret brut n'est révélé **qu'une seule fois** lors de l'activation ou de la rotation dans le panneau **Webhook Entrant Signé (HMAC · n8n / Windmill)**.
- **Vérification temps constant & Anti-Replay (`packages/adapters/src/inbound-webhooks.ts` & `packages/contracts/src/inbound-webhooks.ts`)** :
  - Signature attendue dans l'en-tête HTTP `X-Rakazo-Signature: t=<unix_sec>,v1=<hmac_sha256_hex>`.
  - Chaîne signée canonique : `` `${t}.${rawBody}` `` avec le secret du bot.
  - Rejet automatique si la taille du corps dépasse **`32 Ko`** (`WEBHOOK_MAX_BODY_BYTES = 32_768`), si `|now - t| > 300s` (`WEBHOOK_MAX_AGE_SECONDS = 300`, protection anti-replay), si la signature HMAC échoue (`timingSafeEqual`), ou si la source n'est pas autorisée.
- **Isolation Anti-Injection (`buildInboundWebhookPrompt`)** :
  - Les données JSON tierces (`payload.data`) sont encapsulées dans une enveloppe `<untrusted_tool_result>...</untrusted_tool_result>` avec neutralisation de toute balise fermante injectée.
  - Le fil principal du bot reçoit un événement typé `trigger: "webhook"` et planifie `runContinueJob` via Graphile Worker.

### Exemple d'appel depuis Windmill / n8n / curl

```bash
SECRET="<SECRET_HMAC_COPIE_LORS_DE_L_ACTIVATION>"
TS=$(date +%s)
BODY='{"source":"windmill","event":"lead.qualified","prompt":"Analyse ce nouveau prospect et prépare un brouillon de réponse."}'
SIG=$(printf "%s.%s" "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $2}')

curl -X POST "https://agents.workspacegroupefloteuil.eu/api/webhooks/trigger/<BOT_ID>" \
  -H "Content-Type: application/json" \
  -H "X-Rakazo-Signature: t=${TS},v1=${SIG}" \
  -d "$BODY"
```

---

## P3-B — Banc d'Essai Comparatif « Prompt Arena » (`prompts.arena`)

Permet de comparer côte à côte **2 à 3 variantes d'instructions système** (ou de comparer **OmniRoute Gratuit `$0.00`** vs **OpenRouter**) sur une même requête de test avant d'adopter un prompt en production.

- **Contrats & Scoring Déterministe (`packages/contracts/src/prompt-arena.ts`)** :
  - `scoreArenaResponse` attribue un score `/100` fondé sur trois critères déterministes (**0 token LLM consommé**) : `structure`, `actionability` et `conciseness`, ainsi que le score global `overall`.
- **Exécution Parallèle Multi-Pistes (`packages/adapters/src/prompt-arena.ts`)** :
  - `executePromptArena` exécute tous les candidats en parallèle via `OmniRouteInferenceTransport` (piste `omniroute_free` à `$0.0000` strict par défaut) ou `OPENROUTER_API_KEY` (`openrouter`), chronomètre chaque réponse (`durationMs`), comptabilise les tokens et applique `maskSensitiveData` sur chaque entrée/sortie.
  - L'absence d'une clé sur une piste n'interrompt pas les autres candidats.
- **Interface Web Responsive (`apps/web/src/components/chat/PromptArenaModal.tsx`)** :
  - Accessible directement par le bouton **« Arena A/B »** dans la création d'agent **et** dans les paramètres d'un agent existant (`apps/web/src/pages/Shell.tsx`), avec adoption en **1 clic** de la variante gagnante (`Adopter ces instructions`).
