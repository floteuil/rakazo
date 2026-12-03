import type { ConnectorTool } from "@rakazo/adapter-kit";
import { enterpriseAgentTools } from "./enterprise-tools.js";

export const DELEGATION_TOOL_NAMES = new Set([
  "run_subagent",
  "spawn_bot",
  "archive_bot",
  "delete_bot",
]);

export const builtinAgentTools: ConnectorTool[] = [
  {
    name: "computer_observe",
    description:
      "Capture the current screen of this bot's computer. Returns frame metadata and an image. Observe before coordinate-based actions and whenever another actor may have changed the desktop.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "computer_act",
    description:
      "Perform up to 24 ordered desktop actions on this bot's computer and return the resulting screen. Batch only predictable actions; stop before an outcome you need to inspect. Action kinds: click, move, down, up, type, key, scroll, wait.",
    inputSchema: {
      type: "object",
      properties: {
        actions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: {
                type: "string",
                enum: ["click", "move", "down", "up", "type", "key", "scroll", "wait"],
              },
              x: { type: "number" },
              y: { type: "number" },
              button: { type: "string", enum: ["left", "right"] },
              double: { type: "boolean" },
              text: { type: "string" },
              key: { type: "string" },
              modifiers: { type: "array", items: { type: "string" } },
              direction: { type: "string", enum: ["up", "down"] },
              amount: { type: "number" },
              ms: { type: "number" },
            },
            required: ["kind"],
          },
        },
        observe: { type: "boolean" },
        settle_ms: { type: "number" },
      },
      required: ["actions"],
    },
  },
  {
    name: "list_files",
    description:
      "List files and directories in this bot's home. On a Team Computer, relative paths use the bot folder; use shared/... for shared work or bots/... to inspect the Team root.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
    },
  },
  {
    name: "read_file",
    description:
      "Read a UTF-8 text file from this bot's home. On a Team Computer, relative paths use the bot folder and shared/... accesses shared work. Pass with_hashes: true to prefix each line with '<line>#<hash4>|' anchors for edit_file_patch. Open visual or binary files with open_path instead.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        with_hashes: {
          type: "boolean",
          description:
            "Optional. When true, prefixes each line with '<line>#<hash4>|' anchors so edit_file_patch can target exact line hashes without fragile verbatim quotes.",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description:
      "Write a UTF-8 file into this bot's home. On a Team Computer, relative paths use the bot folder; use shared/... only for work other bots should share.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "attach_file",
    description:
      "Attach a workspace file from this bot's home to the chat thread as an image or common file. The file stays in place; users can open it from the message.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "shell",
    description:
      "Run a command inside this bot's computer. cwd defaults to the bot's folder on a Team Computer and the workspace root on a Private Computer.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string" },
        cwd: { type: "string" },
      },
      required: ["command"],
    },
  },
  {
    name: "open_path",
    description:
      "Open a workspace file or an http(s) URL in its default graphical application on this bot's computer and return the resulting screen.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "launch_app",
    description:
      "Launch an installed graphical application on this bot's computer, optionally with a URI, and return the resulting screen.",
    inputSchema: {
      type: "object",
      properties: {
        application: { type: "string" },
        uri: { type: "string" },
      },
      required: ["application"],
    },
  },
  {
    name: "request_takeover",
    description:
      "Ask the user to take over the computer screen for login or human judgment. Protected input stays off the thread.",
    inputSchema: {
      type: "object",
      properties: { reason: { type: "string" } },
      required: ["reason"],
    },
  },
  {
    name: "remember",
    description:
      "Store a durable fact in this bot's explicit memory (action='save', with optional verbatim user quote), or record a scheduled watch observation baseline (action='observe', watchKey, status='verified'|'unavailable', sourceUrl) to stay quiet when unchanged.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string" },
        path: { type: "string" },
        quote: {
          type: "string",
          description: "Optional exact quote from the user's message proving provenance.",
        },
        action: {
          type: "string",
          enum: ["save", "observe"],
          description:
            "Operation mode: 'save' (default durable memory) or 'observe' (routine delta baseline).",
        },
        watchKey: {
          type: "string",
          description: "Identifier for routine watch baseline when action='observe'.",
        },
        status: {
          type: "string",
          enum: ["verified", "unavailable"],
          description: "Observation status when action='observe'.",
        },
        sourceUrl: {
          type: "string",
          description: "Observed source URL or endpoint when action='observe'.",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "run_subagent",
    description:
      "Run a short-lived helper inside this turn only. It is not a bot: no list entry, no thread, no computer of its own, and it disappears when this turn ends. Never call this because the user asked to create a bot — that is spawn_bot, and spawn_bot alone.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Short label shown in the thread, e.g. scout or reviewer.",
        },
        task: { type: "string", description: "The work the helper should complete." },
        instructions: {
          type: "string",
          description: "Optional extra system instructions for the helper.",
        },
      },
      required: ["name", "task"],
    },
  },
  {
    name: "spawn_bot",
    description:
      "Create a full, regular bot — the same kind the user creates from the + button. It gets its own thread, computer, and memory, and appears as a peer in the bot list. Do not also call run_subagent. Creating the bot is the whole action. Only set prompt if the user asked that new bot to start work immediately.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        title: { type: "string" },
        description: {
          type: "string",
          description:
            "Short public summary of what the new bot is for. Teammates see it in their bot directory.",
        },
        instructions: {
          type: "string",
          description:
            "Private operating instructions for the new bot. Only that bot sees them, as its system prompt.",
        },
        prompt: {
          type: "string",
          description: "Optional first task to run in the new bot's thread.",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "archive_bot",
    description:
      "Archive a bot this bot created. Archiving stops its work and routines, hides it from the active list, and preserves its conversation, memory, and files for the user to restore or delete later. confirm_name must exactly match its name. This cannot archive you, bots the user created, or bots another bot created.",
    inputSchema: {
      type: "object",
      properties: {
        confirm_name: { type: "string", description: "Exact current name of the bot to archive." },
        bot_id: {
          type: "string",
          description:
            "Optional bot id. If omitted, the unique bot this bot created with confirm_name is archived.",
        },
      },
      required: ["confirm_name"],
    },
  },
  {
    name: "web_search",
    description:
      "Search the web using SearXNG. Returns structured search results and citations from multiple search engines.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search terms or question." },
        categories: {
          type: "string",
          description: "Optional category filter: general, news, science, it.",
        },
        language: {
          type: "string",
          description: "Optional language code (e.g. 'fr', 'en', 'auto').",
        },
        time_range: {
          type: "string",
          description: "Optional time range filter: day, week, month, year.",
        },
        max_results: {
          type: "number",
          description: "Maximum number of search results to return (default 10).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "web_scrape",
    description:
      "Scrape and extract clean readable text and markdown from a public webpage or documentation URL.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Full HTTP or HTTPS URL of the webpage to scrape.",
        },
        selector: {
          type: "string",
          description: "Optional CSS selector or section hint to focus extraction.",
        },
        maxLength: {
          type: "number",
          description: "Maximum character length of returned content (default 20000).",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "read_skill",
    description:
      "Read the full markdown documentation and instructions of an indexed skill by its slug or name (action='read'), or save/patch a reusable anonymized procedural learned skill after solving a multi-step workflow (action='save'|'patch').",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "The slug or exact name of the skill to read, save, or patch.",
        },
        action: {
          type: "string",
          enum: ["read", "save", "patch"],
          description:
            "Skill operation: 'read' (default), 'save' (create/update learned skill), or 'patch' (update exact passage).",
        },
        description: {
          type: "string",
          description:
            "One-line trigger description starting with 'Utiliser quand...' when action='save'.",
        },
        content: {
          type: "string",
          description: "Anonymized reusable Markdown procedure body when action='save'.",
        },
        old: {
          type: "string",
          description: "Exact unique passage to replace when action='patch'.",
        },
        new: {
          type: "string",
          description: "Replacement passage when action='patch'.",
        },
      },
      required: ["name"],
    },
  },
  ...enterpriseAgentTools,
];

/**
 * Outils additifs Rakazo VibeCode P0 injectés dans l'exécuteur sans altérer
 * l'invariant historique à 99 entrées de `builtinAgentTools`.
 */
export const vibeCodeP0AgentTools: ConnectorTool[] = [
  {
    name: "repo_map",
    description:
      "Generate a compact token-budgeted architectural map of files and exported symbols/functions/classes across this bot's workspace without reading full files.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Optional subdirectory to inspect (defaults to workspace root).",
        },
        focusPaths: {
          type: "array",
          items: { type: "string" },
          description: "Optional relative file paths to boost in centrality ranking.",
        },
        maxTokens: {
          type: "number",
          description: "Optional token budget cap (default 1500, max 4000).",
        },
      },
    },
  },
  {
    name: "edit_file_patch",
    description:
      "Surgically edit an existing UTF-8 file without rewriting the whole file. Supports either Aider-style SEARCH/REPLACE blocks ('patch') or an 'edits' array ({ search, replace, replaceAll? } or { startAnchor, endAnchor?, replace } using '<line>#<hash4>' anchors from read_file with_hashes:true). Automatically snapshots the previous file for 1-click rollback.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        patch: {
          type: "string",
          description:
            "One or more Aider SEARCH/REPLACE blocks: <<<<<<< SEARCH\\n...\\n=======\\n...\\n>>>>>>> REPLACE",
        },
        edits: {
          type: "array",
          description:
            "Alternative array of search/replace or hash-anchor edits using '<line>#<hash4>' anchors from read_file(with_hashes: true).",
          items: {
            type: "object",
            properties: {
              search: { type: "string" },
              replace: { type: "string" },
              replaceAll: { type: "boolean" },
              startAnchor: { type: "string" },
              endAnchor: { type: "string" },
            },
            required: ["replace"],
          },
        },
        verify: {
          type: "boolean",
          description:
            "Optional. When true, runs lightweight post-edit syntax/diagnostic verification (JSON parse or node/tsc check when available in sandbox).",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "code_mode_run",
    description:
      "Execute an isolated JavaScript orchestration script inside a strict sandbox (`node:vm`) that batches multiple permitted tool calls in a single turn using `await callTool(name, args)` or `tools.<name>(args)`. Respects Plan/Act mode, ExecPolicy, and bot permissions.",
    inputSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description:
            "Async JS snippet body. Available helpers: `callTool(name, args)`, `tools.<name>(args)`, `console.log(...)`. Return the final structured result.",
        },
        timeoutMs: {
          type: "number",
          description: "Optional execution timeout in ms (default 15000, max 20000).",
        },
      },
      required: ["code"],
    },
  },
];

/**
 * Outils additifs Rakazo VibeCode P1 injectés dans l'exécuteur (`workspace_search` avec
 * support `.rakazoignore`/Qdrant/BM25 et `memory_decisions` pour l'audit mémoire).
 */
export const vibeCodeP1AgentTools: ConnectorTool[] = [
  {
    name: "workspace_search",
    description:
      "Search indexed files in this bot's workspace by keywords/concepts (BM25 + optional Qdrant sync), respecting `.rakazoignore` and secret exclusions. Returns ranked chunks with exact line numbers.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords, symbol names, or natural query." },
        path: {
          type: "string",
          description: "Optional subdirectory to restrict the search.",
        },
        limit: {
          type: "number",
          description: "Maximum chunks to return (default 6, max 15).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "memory_decisions",
    description:
      "Inspect the durable memory audit log (accepted saves, duplicate skips, safety rejections, and LRU archive evictions) for this bot.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "Optional maximum recent decisions to return (default 20).",
        },
      },
    },
  },
];

/**
 * Outils additifs Rakazo VibeCode P2 injectés dans l'exécuteur (`discover_instructions`
 * pour `AGENTS.md`/`.rakazorules` et `invoke_acp_agent` strictement opt-in sur liste blanche).
 */
export const vibeCodeP2AgentTools: ConnectorTool[] = [
  {
    name: "discover_instructions",
    description:
      "Discover hierarchical workspace instruction files (`AGENTS.md`, `.rakazorules`, `CLAUDE.md`) bounded cleanly and obeying `.rakazoignore`.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "invoke_acp_agent",
    description:
      "Send a task to an allowlisted external ACP / A2A compatible agent (`RAKAZO_ACP_ALLOWLIST`). Strictly fail-closed unless explicitly allowlisted.",
    inputSchema: {
      type: "object",
      properties: {
        endpointUrl: { type: "string", description: "Allowlisted HTTPS ACP/A2A endpoint URL." },
        agentId: { type: "string", description: "Target agent identifier on remote endpoint." },
        prompt: { type: "string", description: "Structured task prompt (secrets redacted)." },
        executionMode: {
          type: "string",
          enum: ["plan", "act"],
          description: "Target mode requested (defaults to plan).",
        },
      },
      required: ["endpointUrl", "agentId", "prompt"],
    },
  },
];
