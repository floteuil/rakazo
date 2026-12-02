# OpenRouter Dynamic Per-Bot Model Selector

Rakazo separates inference into two strictly isolated tracks selectable per chatbot (both during creation and retroactively in **Paramètres du bot** on mobile and desktop):

1. **Gratuit (OmniRoute Free)** — Strictly locked to zero-cost `$0.00` OmniRoute combos (`combo/rakazo-*`) by usage tags (`coding`, `writing`, `reasoning`, `fast`, `analysis`). Paid OpenRouter slugs are explicitly stripped whenever `mode === "free"`.
2. **OpenRouter (Premium)** — Uses the workspace's AES-256-GCM encrypted OpenRouter API key on the server with per-bot model selection:
   - **Preset 1 (Default)**: `openai/gpt-oss-120b` (*ChatGPT OSS 120B* — backward-compatible default for all legacy bots without an explicit `model` field).
   - **Preset 2 (Recommended)**: `deepseek/deepseek-v4.1-flash-1017` (*DeepSeek V4.1 Flash* — 1M context window + low-cost `input_cache_read`).
   - **Option 3 (Custom OpenRouter Slug)**: Any valid OpenRouter model slug matching `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$` (e.g., `anthropic/claude-sonnet-4`, `google/gemini-2.5-pro`). Includes an optional **Vérifier** button backed by `models.inspectOpenRouter` (`/api/v1/models` cached 15 minutes).

---

## Token & Cost Optimizations Active on Every OpenRouter Model

Whether a bot uses a preset or a brand-new custom slug, the runtime applies the full Rakazo token-optimization stack:

| Optimization | Module | Behavior |
| :--- | :--- | :--- |
| **4-Block KV Prefix Caching** | `executor.ts`, `prefix-caching.ts` | Static Block A guardrails + Block B memory/skills maximize OpenRouter `cached_tokens` / `input_cache_read` cache hits. |
| **5-Min Cold-Cache Tool Pruning** | `pi-runtime.ts` | Keeps hot cache prefixes byte-identical for 5 minutes, then prunes verbose historical `toolResult` payloads (`> 2,000` chars). |
| **Asymmetric History Compaction** | `pi-runtime.ts`, `memory-asymmetry.ts` | Above 50 messages, sanctuarizes 100 % of `user` prompts and the trailing 10 messages while compacting verbose middle tool/assistant turns. |
| **Tool Output Compaction & Offloading** | `tool-compacting.ts` | Compacts verbose tool JSON outputs immediately and offloads `> 16 KB` payloads to `.rakazo/outputs/<sha256>.txt`. |
| **Model-Calibrated Memory Budgets** | `memory-budget.ts` | Enforces bounded `MEMORY.md` LRU eviction tailored to `gpt-oss-120b`, `deepseek`, `claude`, `gemini`, `mistral`, and `default`. |
| **Dynamic Model Synthesis** | `openrouter-models.ts` | Automatically builds a valid OpenRouter `openai-completions` descriptor with live `contextWindow` and safe `maxTokens` caps even when a slug is not yet in static bundled catalogs. |
| **2-Tier Progressive Skill Injection** | `skills.ts`, `executor.ts` | Directly injects compact `< 4 KB` skills (up to `12 KB` total) and indexes larger skills for on-demand `read_skill`. |
| **Semantic Same-Request Dedup** | `same-request.ts`, `router.ts` | Prevents duplicate concurrent runs on double-taps/retries. |

---

## Security Guardrails

- **Slug Validation**: Strict Zod regex (`OpenRouterModelIdSchema`) blocks whitespace, path traversal (`..`), query strings (`?`), control chars, and arbitrary URLs before DB storage or runtime execution.
- **No Key Exposure**: OpenRouter API credentials remain encrypted on the server (`UserModelCredential` + `Secret`); `models.inspectOpenRouter` queries only OpenRouter's public `/api/v1/models` catalog without passing any private token.
- **Strict OmniRoute Boundary**: `extractBotInferenceConfig` and `repos.ts` discard any `model` override when a bot is configured with `mode: "free"`.
