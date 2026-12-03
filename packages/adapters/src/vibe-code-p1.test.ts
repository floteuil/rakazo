import type { AdapterContext, MemorySnapshot, MemoryStore } from "@rakazo/adapter-kit";
import {
  ALL_SOVEREIGN_TOOL_NAMES,
  detectDuplicateMemoryContent,
  evaluateToolPermissionPipeline,
  isBannedAutoApproveTarget,
  matchGlobPattern,
  type PermissionRule,
} from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  builtinAgentTools,
  buildWorkspaceRepoMap,
  isPlanModeToolAllowed,
  isReadOnlyAgentToolCall,
  isToolPermitted,
  loadAgentMemoryContext,
  parseRakazoIgnore,
  readBotMemoryDecisions,
  recordBotMemoryDecision,
  searchWorkspaceIndexed,
  vibeCodeP1AgentTools,
} from "./index.js";

function createInMemoryStore(): MemoryStore {
  type FakeDoc = MemorySnapshot["documents"][number];
  const docs = new Map<string, FakeDoc>();
  return {
    describe: () => ({
      id: "fake-memory",
      name: "Fake",
      contractVersion: "1.0.0",
      adapterVersion: "0.1.0",
      capabilities: { search: false, revisions: true, markdownPortable: true },
    }),
    async read(req) {
      const prefix = req.scope === "bot" ? `bot:${req.botId}:` : "user:";
      const found: FakeDoc[] = [];
      for (const [k, v] of docs.entries()) {
        if (!k.startsWith(prefix)) continue;
        if (req.path && v.path !== req.path) continue;
        found.push(v);
      }
      return { documents: found };
    },
    async search() {
      return [];
    },
    async commit(req) {
      const prefix = req.scope === "bot" ? `bot:${req.botId}:` : "user:";
      const key = `${prefix}${req.path}`;
      const prev = docs.get(key);
      const rev = (prev?.revision ?? 0) + 1;
      const doc: FakeDoc = {
        id: key,
        path: req.path,
        content: req.content,
        revision: rev,
        updatedAt: new Date().toISOString(),
      };
      docs.set(key, doc);
      return { id: key, revision: rev, path: req.path, content: req.content };
    },
    async *exportMarkdown() {},
    async importMarkdown() {
      return { id: "MEMORY.md", revision: 1, path: "MEMORY.md", content: "" };
    },
  };
}

const dummyCtx: AdapterContext = {
  operationId: "op1",
  traceId: "tr1",
  workspaceId: "ws1",
  userId: "u1",
  botId: "bot1",
  signal: new AbortController().signal,
};

describe("Rakazo VibeCode P1 — ToolInspectionManager & Wildcard PermissionRules", () => {
  it("matches glob patterns cleanly without ReDoS and enforces strict invariant counts", () => {
    expect(ALL_SOVEREIGN_TOOL_NAMES).toHaveLength(96);
    expect(builtinAgentTools).toHaveLength(99);
    expect(vibeCodeP1AgentTools.map((t) => t.name)).toEqual([
      "workspace_search",
      "memory_decisions",
    ]);

    expect(matchGlobPattern("github_*", "github_search_repos")).toBe(true);
    expect(matchGlobPattern("github_*", "notion_search")).toBe(false);
    expect(matchGlobPattern("pnpm test*", "pnpm test --filter @rakazo/adapters")).toBe(true);
    expect(matchGlobPattern("src/**", "src/auth/login.ts")).toBe(true);

    // System platform isolation & Plan mode allowance
    expect(isToolPermitted("workspace_search", { connectors: { system_platform: false } })).toBe(
      false,
    );
    expect(isToolPermitted("memory_decisions", { connectors: { system_platform: false } })).toBe(
      false,
    );
    expect(isPlanModeToolAllowed("workspace_search")).toBe(true);
    expect(isPlanModeToolAllowed("memory_decisions")).toBe(true);
  });

  it("never lets wildcard allow rules bypass ExecPolicy, Plan mode, or Codex banned auto-approve patterns", () => {
    const permissiveRules: PermissionRule[] = [
      {
        id: "r_allow_all",
        toolPattern: "*",
        effect: "allow",
        scope: "bot",
        createdAt: new Date().toISOString(),
      },
    ];

    // 1. ExecPolicy permanent block overrides allow-*
    const secretRes = evaluateToolPermissionPipeline({
      toolName: "shell",
      args: { command: "cat .env.production" },
      executionMode: "act",
      isReadOnlyFn: isReadOnlyAgentToolCall,
      permissionRules: permissiveRules,
    });
    expect(secretRes.decision).toBe("deny");
    expect(secretRes.source).toBe("exec_policy");

    // 2. Plan mode block overrides allow-*
    const planRes = evaluateToolPermissionPipeline({
      toolName: "edit_file_patch",
      args: { path: "src/app.ts", patch: "..." },
      executionMode: "plan",
      isReadOnlyFn: isReadOnlyAgentToolCall,
      permissionRules: permissiveRules,
    });
    expect(planRes.decision).toBe("deny");
    expect(planRes.source).toBe("plan_mode");

    // 3. Codex banned auto-approve targets force ask despite allow-*
    expect(isBannedAutoApproveTarget("shell", { command: "bash -c 'echo hi'" })).toBe(true);
    expect(isBannedAutoApproveTarget("shell", { command: "git push origin main" })).toBe(true);
    expect(isBannedAutoApproveTarget("odoo_post_invoice")).toBe(true);
    expect(isBannedAutoApproveTarget("shell", { command: "pnpm test" })).toBe(false);

    const bannedShellRes = evaluateToolPermissionPipeline({
      toolName: "shell",
      args: { command: "python3 -c 'print(1)'" },
      executionMode: "act",
      isReadOnlyFn: isReadOnlyAgentToolCall,
      permissionRules: permissiveRules,
    });
    expect(bannedShellRes.decision).toBe("ask");
    expect(bannedShellRes.source).toBe("banned_auto_approve");
  });

  it("evaluates deny > ask > allow precedence and thread-scoped overrides", () => {
    const rules: PermissionRule[] = [
      {
        id: "r_odoo_ask",
        toolPattern: "odoo_*",
        effect: "ask",
        scope: "bot",
        createdAt: new Date().toISOString(),
      },
      {
        id: "r_odoo_deny_post",
        toolPattern: "odoo_post_invoice",
        effect: "deny",
        scope: "bot",
        createdAt: new Date().toISOString(),
      },
      {
        id: "r_shell_test",
        toolPattern: "shell",
        argPattern: "pnpm test*",
        effect: "allow",
        scope: "thread",
        threadId: "t_1",
        createdAt: new Date().toISOString(),
      },
    ];

    expect(
      evaluateToolPermissionPipeline({
        toolName: "odoo_post_invoice",
        executionMode: "act",
        isReadOnlyFn: isReadOnlyAgentToolCall,
        permissionRules: rules,
      }).decision,
    ).toBe("deny");

    expect(
      evaluateToolPermissionPipeline({
        toolName: "odoo_create_quote",
        executionMode: "act",
        isReadOnlyFn: isReadOnlyAgentToolCall,
        permissionRules: rules,
      }).decision,
    ).toBe("ask");

    expect(
      evaluateToolPermissionPipeline({
        toolName: "shell",
        args: { command: "pnpm test --filter @rakazo/contracts" },
        executionMode: "act",
        isReadOnlyFn: isReadOnlyAgentToolCall,
        permissionRules: rules,
        threadId: "t_1",
      }).decision,
    ).toBe("allow");
  });
});

describe("Rakazo VibeCode P1 — MemoryDecisions Audit & Duplicate Guard", () => {
  it("detects duplicate memory lines while permitting novel entries", () => {
    const existing = "- Le client préfère les devis Odoo en mode brouillon\n- Adresse : Lille";
    expect(
      detectDuplicateMemoryContent(
        existing,
        "  - le client préfère les devis odoo en mode brouillon  ",
      ).duplicate,
    ).toBe(true);
    expect(
      detectDuplicateMemoryContent(existing, "- Nouveau contact : Thomas à Valenciennes").duplicate,
    ).toBe(false);
  });

  it("persists redacted MemoryDecisions without polluting <durable_memory> prompt context", async () => {
    const memory = createInMemoryStore();
    await memory.commit(
      { scope: "bot", botId: "bot1", path: "MEMORY.md", content: "- Fait durable validé" },
      dummyCtx,
    );

    const syntheticSecret = ["sk", "fake-test-secret-0123456789abcdef"].join("-");
    await recordBotMemoryDecision(
      memory,
      {
        botId: "bot1",
        kind: "secret_rejected",
        path: "MEMORY.md",
        summary: `Tentative avec ${syntheticSecret}`,
        reasonFr: "Secret détecté",
      },
      dummyCtx,
    );
    await recordBotMemoryDecision(
      memory,
      {
        botId: "bot1",
        kind: "accepted",
        path: "MEMORY.md",
        summary: "- Fait durable validé",
      },
      dummyCtx,
    );

    const log = await readBotMemoryDecisions(memory, "bot1", dummyCtx);
    expect(log).toHaveLength(2);
    expect(log[0]!.summary).not.toContain(syntheticSecret);

    const promptMemory = await loadAgentMemoryContext(memory, "bot1", dummyCtx);
    expect(promptMemory).toContain("Fait durable validé");
    expect(promptMemory).not.toContain("memory-decisions");
    expect(promptMemory).not.toContain("secret_rejected");
  });
});

describe("Rakazo VibeCode P1 — .rakazoignore, WorkspaceIndex (BM25 + Qdrant) & RepoMap", () => {
  it("filters custom .rakazoignore paths in both workspace_search and repo_map", async () => {
    const files: Record<string, string> = {
      ".rakazoignore": "private/\n*.draft.md\n",
      "src/billing.ts":
        "export function calculateVatTotal(amountCents: number) {\n  return Math.round(amountCents * 1.2);\n}\n",
      "private/salaries.ts": "export const ceoSalary = 999999;\n",
      "notes/plan.draft.md": "# calculateVatTotal draft\n",
      ".env": "FAKE_DEMO_ENV=never_indexed_value\n",
    };

    const listFiles = async (rel: string) => {
      if (rel === "") {
        return [
          { path: ".rakazoignore", name: ".rakazoignore", kind: "file", size: 30 },
          { path: ".env", name: ".env", kind: "file", size: 40 },
          { path: "src", name: "src", kind: "directory" },
          { path: "private", name: "private", kind: "directory" },
          { path: "notes", name: "notes", kind: "directory" },
        ];
      }
      if (rel === "src") {
        return [{ path: "src/billing.ts", name: "billing.ts", kind: "file", size: 95 }];
      }
      if (rel === "private") {
        return [{ path: "private/salaries.ts", name: "salaries.ts", kind: "file", size: 40 }];
      }
      if (rel === "notes") {
        return [{ path: "notes/plan.draft.md", name: "plan.draft.md", kind: "file", size: 35 }];
      }
      return [];
    };
    const readFile = async (rel: string) => files[rel] ?? null;

    expect(parseRakazoIgnore(files[".rakazoignore"])).toContain("private");

    const searchRes = await searchWorkspaceIndexed({
      botId: "bot_test",
      query: "calculateVatTotal",
      listFiles,
      readFile,
    });
    expect(searchRes.backend).toBe("bm25_local");
    expect(searchRes.hits).toHaveLength(1);
    expect(searchRes.hits[0]!.path).toBe("src/billing.ts");
    expect(searchRes.hits[0]!.snippet).toContain("calculateVatTotal");

    const mapRes = await buildWorkspaceRepoMap({ listFiles, readFile });
    expect(mapRes.map).toContain("src/billing.ts");
    expect(mapRes.map).not.toContain("private/salaries.ts");
    expect(mapRes.map).not.toContain("plan.draft.md");
  });

  it("syncs workspace chunks to Qdrant when QDRANT_URL is configured and reachable", async () => {
    vi.stubEnv("QDRANT_URL", "http://qdrant.local:6333");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));

    try {
      const searchRes = await searchWorkspaceIndexed({
        botId: "bot_qdrant",
        query: "invoiceHelper",
        listFiles: async () => [
          { path: "src/invoice.ts", name: "invoice.ts", kind: "file", size: 64 },
        ],
        readFile: async (p) =>
          p === "src/invoice.ts" ? "export function invoiceHelper() { return 42; }\n" : null,
      });
      expect(searchRes.backend).toBe("qdrant+bm25");
      expect(searchRes.hits[0]!.path).toBe("src/invoice.ts");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
      fetchSpy.mockRestore();
    }
  });
});
