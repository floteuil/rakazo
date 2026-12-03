# Changelog

Notable product changes in Rakazo. This is for people following the repo, not a dump of every commit. GitHub Releases still mark tagged builds.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **Mobile & Web UI Crash Resilience (Zero-Regression Anti-Black-Screen Hardening)**:
  - **Multi-Layer React `ResilientErrorBoundary`** (`apps/web/src/components/chat/ResilientErrorBoundary.tsx`, wired in `App.tsx` & per-message in `Shell.tsx`): Prevents full-page black-screen unmounts on transient DOM or render errors, with 1-shot automatic recovery for `removeChild` / `insertBefore` browser mutations, readable plain-text fallback cards in the transcript, 1-tap manual retry/reload, and automatic Flight Recorder telemetry (`reportClientDiagnosticError`).
  - **Anti-Translate Streaming DOM Protection**: Switched `apps/web/index.html` to `lang="fr" translate="no"` + `<meta name="google" content="notranslate" />` and marked `.rk-chat-markdown` and transcript message wrappers `translate="no"` to eliminate Chrome Android auto-translate DOM collisions during token streaming.
  - **Mobile Memory & Streaming Render Guards**: Added lightweight plain streaming fallback above `40 KB` in `ChatMarkdown` (`packages/chat-ui/src/markdown.web.tsx`) and expandable `24 KB` initial truncation in `ToolActivityAccordion.tsx`.
  - Documentation added in `docs/MOBILE_CRASH_RESILIENCE.md`.
- **Rakazo VibeCode P3 (Signed Inbound HMAC Webhooks, Prompt Arena A/B & Documentation Hub)**:
  - **Signed Inbound Webhooks (`POST /api/webhooks/trigger/:botId`, `inbound-webhooks.ts`)**: Cryptographically authenticated external agent triggers for n8n, Windmill, and GitHub using `X-Rakazo-Signature: t=<unix>,v1=<hmac_sha256>` verified in constant time with a 300s anti-replay window, 32 KB payload limit, per-bot rate limiting, AES-256-GCM encrypted secrets via `EncryptedSecretStore`, `<untrusted_tool_result>` tag neutralization, `bots.getWebhookStatus` / `bots.configureWebhook` RPCs, and a collapsible HMAC configuration panel in `BotGovernancePanels`.
  - **Prompt Arena A/B Benchmark (`prompts.arena`, `executePromptArena`, `PromptArenaModal`)**: Parallel A/B prompt & track benchmark comparing candidate prompts across OmniRoute Free (`$0.00`) and OpenRouter on latency, token usage, deterministic 0-token structural quality score (`scoreArenaResponse`), secret redaction, and 1-click adoption during bot creation and editing.
  - **Optimal Documentation Hub (`docs/README.md` & `docs/VIBECODE_P3_ARCHITECTURE.md`)**: Centralized repository index covering Quick Start, Environment Variables, VibeCode P0–P3 architectures, Dual-Track Inference, 19 MCPs / 3,538 Skills, Cybersecurity Perimeter, and Diagnostics.
- **Rakazo VibeCode P2 (`/slash` YAML Recipes, Hierarchical `AGENTS.md` Discovery & ACP/A2A Gateway)**:
  - **1-Tap `/slash` Workflow Recipes (`workflow-recipes.ts`)**: 5 built-in workflows (`/plan-arch`, `/review-diff`, `/fix-chirurgical`, `/audit-seo`, `/cr-reunion`) plus custom `.rakazo/recipes/*.yaml` support via safe YAML parser, `bots.listRecipes`, and responsive `SlashRecipePopover` composer integration with automatic `Plan`/`Act` switching.
  - **Hierarchical `AGENTS.md` / `.rakazorules` (`instruction-discovery.ts`)**: Automatic bounded discovery (`8 KB` max) respecting `.rakazoignore` & secret masking in Block B + `discover_instructions` tool.
  - **Sovereign ACP / A2A Interoperability (`acp-protocol.ts`, `acp-gateway.ts`)**: Authenticated `a2a.agentCard`, opt-in `a2a.invokeExternal` & `invoke_acp_agent` strictly fail-closed on `RAKAZO_ACP_ALLOWLIST` with HTTPS & anti-SSRF enforcement.
  - Documentation added in `docs/VIBECODE_P2_ARCHITECTURE.md`.
- **Rakazo VibeCode P1 (`ToolInspectionManager` Wildcard Rules, `.rakazoignore`, `workspace_search`, `MemoryDecisions` & Post-Patch Verify)**:
  - **Composable `ToolInspectionManager` & Wildcard Permission Rules (`permission-rules.ts`)**: Glob wildcard rules per bot/thread (`toolPattern`, `argPattern`, `allow | ask | deny`) with strict precedence (`ExecPolicy` & `Plan` never bypassable) and Codex `isBannedAutoApproveTarget` guard preventing silent auto-approval of `bash -c`, `python -c`, `rm`, `git push`, or critical tools. Managed via `bots.addPermissionRule` / `bots.removePermissionRule` and the Web UI governance panel.
  - **`.rakazoignore` + `workspace_search` (BM25 + Optional Qdrant) & `MemoryDecisions` Audit (`memory-decisions.ts`)**: Line-cited workspace search respecting `.rakazoignore` & secret exclusions with `$0.00` BM25 + optional Qdrant sync, duplicate memory prevention (`detectDuplicateMemoryContent`), isolated `.rakazo/memory-decisions.json` audit trail (`bots.memoryDecisions`, `memory_decisions` tool, and Web UI audit viewer).
  - **Post-Patch Syntax Auto-Verification**: Optional `verify: true` flag on `edit_file_patch` running lightweight `.json` / `.js` syntax checks in the same turn.
  - Documentation added in `docs/VIBECODE_P1_ARCHITECTURE.md`.
- **Rakazo VibeCode P0 (`Plan/Act` + `ExecPolicy`, `edit_file_patch`, `repo_map`, Snapshots/Rollback & `CodeMode`)**:
  - **Execution Mode `Plan` (strict read-only) ↔ `Act` (execution)** with permanent `ExecPolicy` shell guardrails (`rm -rf /`, `.env`/SSH secret reads, `curl | sh`, `sudo`), tool-list filtering in `executor.ts`, and a 1-tap `⚡ Act | 🛡️ Plan` toggle bar above the composer.
  - **Surgical Code Intelligence (`repo_map`, `read_file(with_hashes: true)`, `edit_file_patch`)**: Token-budgeted workspace symbol/centrality mapping, FNV-1a `<line>#<hash4>` line-anchored edits + Aider `SEARCH/REPLACE` fuzzy-indent patches (`applySurgicalPatch`), automatic `.rakazo/snapshots/` pre-edit backups, compact Myers `file_diff` chat blocks (`FileDiffCard`), and authenticated 1-click restoration (`threads.rollbackFile`).
  - **Hardened `CodeMode` (`code_mode_run`)**: Isolated `node:vm` multi-tool JS orchestrator (`codeGeneration: { strings: false, wasm: false }`, static security validator, 20-call budget, full `applyTool` policy & secret-redaction inheritance).
  - Documentation added in `docs/VIBECODE_P0_ARCHITECTURE.md`.
- **Dynamic Per-Bot OpenRouter Model Selector (Retroactive & Token-Optimized)**: Agents switched to the OpenRouter track now support per-bot model selection across **ChatGPT OSS 120B** (`openai/gpt-oss-120b`), **DeepSeek V4.1 Flash** (`deepseek/deepseek-v4.1-flash-1017`), or any validated custom OpenRouter slug (`provider/model`), with live `models.inspectOpenRouter` verification, dynamic `@earendil-works/pi-ai` descriptor synthesis for newly released OpenRouter models, strict isolation from OmniRoute's `$0.00` free track, and full token-optimization parity (KV Prefix Caching, Cold-Cache Pruning, Asymmetric >50-message compaction, tool output compaction, and calibrated memory budgets).
- Voice mode: speak replies, hold-to-talk dictation, and half-duplex calls. Speech sits behind a `VoiceProvider` interface (ElevenLabs, OpenAI, Cartesia) so the product is not tied to one vendor. Keys stay on the server.
- Electron first-run: Docker (default) or this Mac. This Mac runs the bot shell as you, with working directories under your home folder. macOS does not show its own permission dialog; the consent is Rakazo's. The choice is owner-only and is refused when `SANDBOX_PROVIDER` is not `docker` (so E2B and test fakes cannot enable it).
- GitHub Copilot and SuperGrok / X Premium sign-in via Pi device-code OAuth (`openai-codex`, `github-copilot`, `xai`). Claude Pro is still omitted because Pi's Claude login uses a localhost callback that does not work from the web app.
- Spawn peer bots (each with its own thread and computer) and short-lived in-thread subagents.
- ChatGPT Plus or Pro sign-in for model access.
- Mobile: point the app at a self-hosted API origin, a native iOS inbox, and take control of the live desktop.
- Revoke for connected Composio plugins.
- Routines in plain language instead of raw cron.

### Removed

- Unused Grant folder picker in the desktop app. Bots never got a host folder that way.

## [0.1.0-beta] - 2026-08-13

Initial public beta: web, Electron, and Expo clients; Pi runtime; Docker and E2B computers; plugins; one thread, computer, memory, routines, and history per bot.
