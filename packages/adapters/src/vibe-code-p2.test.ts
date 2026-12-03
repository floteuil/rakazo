import {
  ALL_SOVEREIGN_TOOL_NAMES,
  buildRakazoA2AAgentCard,
  matchWorkflowRecipes,
  parseWorkflowRecipeYaml,
  renderWorkflowRecipePrompt,
  serializeWorkflowRecipeYaml,
  SOVEREIGN_WORKFLOW_RECIPES,
  validateAcpEndpointUrl,
} from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  builtinAgentTools,
  discoverWorkspaceInstructions,
  discoverWorkspaceWorkflowRecipes,
  invokeAcpExternalAgent,
  isPlanModeToolAllowed,
  isToolPermitted,
  vibeCodeP2AgentTools,
} from "./index.js";

describe("Rakazo VibeCode P2 — Workflow Recipes YAML & Slash Commands", () => {
  it("provides sovereign default slash recipes and roundtrips safe YAML serialization", () => {
    expect(SOVEREIGN_WORKFLOW_RECIPES.length).toBeGreaterThanOrEqual(5);
    const seo = SOVEREIGN_WORKFLOW_RECIPES.find((r) => r.slashCommand === "/audit-seo");
    expect(seo).toBeDefined();
    expect(matchWorkflowRecipes(SOVEREIGN_WORKFLOW_RECIPES, "seo")).toHaveLength(1);

    const rendered = renderWorkflowRecipePrompt(seo!, { mot_cle: "handitech lille" });
    expect(rendered).toContain("handitech lille");
    expect(rendered).toContain("(non précisé)");

    const yaml = serializeWorkflowRecipeYaml(seo!);
    const parsed = parseWorkflowRecipeYaml(yaml);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.recipe.slashCommand).toBe("/audit-seo");
      expect(parsed.recipe.recommendedMode).toBe("plan");
      expect(parsed.recipe.variables.length).toBe(seo!.variables.length);
    }

    const bad = parseWorkflowRecipeYaml("slashCommand: invalid_no_slash\ntitle: X\n");
    expect(bad.ok).toBe(false);
  });

  it("merges custom workspace .rakazo/recipes/*.yaml cleanly over built-ins", async () => {
    const customYaml = [
      'id: "custom-deploy-check"',
      'slashCommand: "/deploy-check"',
      'title: "Check Coolify Prod"',
      'description: "Vérifie la santé de prod"',
      "recommendedMode: plan",
      "variables:",
      "  - key: env",
      '    label: "Environnement"',
      "    required: true",
      "promptTemplate: |",
      "  Vérifie la production pour {{env}} en lecture seule.",
    ].join("\n");

    const list = await discoverWorkspaceWorkflowRecipes({
      listFiles: async (rel) =>
        rel === ".rakazo/recipes"
          ? [
              { path: ".rakazo/recipes/deploy.yaml", name: "deploy.yaml", kind: "file" },
              { path: ".rakazo/recipes/broken.yaml", name: "broken.yaml", kind: "file" },
            ]
          : [],
      readFile: async (rel) => {
        if (rel === ".rakazo/recipes/deploy.yaml") return customYaml;
        if (rel === ".rakazo/recipes/broken.yaml") return "slashCommand: bad";
        return null;
      },
    });

    expect(list.some((r) => r.slashCommand === "/deploy-check")).toBe(true);
    expect(list.some((r) => r.slashCommand === "/plan-arch")).toBe(true);
  });
});

describe("Rakazo VibeCode P2 — Hierarchical AGENTS.md & .rakazorules Discovery", () => {
  it("discovers root and subdir AGENTS.md while respecting .rakazoignore and redacting secrets", async () => {
    const fakeSecret = ["sk", "fake-instructions-secret-1234567890"].join("-");
    const files: Record<string, string> = {
      ".rakazoignore": "ignored-dir/\n",
      "AGENTS.md": "Always run pnpm test before finishing.",
      ".rakazorules": `Never leak tokens like ${fakeSecret}.`,
      "apps/AGENTS.md": "Use strict TypeScript in apps/.",
      "ignored-dir/AGENTS.md": "SHOULD_BE_IGNORED",
    };

    const res = await discoverWorkspaceInstructions({
      listFiles: async (rel) => {
        if (rel === "") {
          return [
            { path: "AGENTS.md", name: "AGENTS.md", kind: "file" },
            { path: ".rakazorules", name: ".rakazorules", kind: "file" },
            { path: "apps", name: "apps", kind: "directory" },
            { path: "ignored-dir", name: "ignored-dir", kind: "directory" },
          ];
        }
        if (rel === "apps") {
          return [{ path: "apps/AGENTS.md", name: "AGENTS.md", kind: "file" }];
        }
        if (rel === "ignored-dir") {
          return [{ path: "ignored-dir/AGENTS.md", name: "AGENTS.md", kind: "file" }];
        }
        return [];
      },
      readFile: async (rel) => files[rel] ?? null,
    });

    expect(res.files.map((f) => f.path)).toEqual([".rakazorules", "AGENTS.md", "apps/AGENTS.md"]);
    expect(res.promptBlock).toContain("<workspace_instructions>");
    expect(res.promptBlock).toContain("Always run pnpm test before finishing.");
    expect(res.promptBlock).not.toContain("SHOULD_BE_IGNORED");
    expect(res.promptBlock).not.toContain(fakeSecret);
  });
});

describe("Rakazo VibeCode P2 — ACP / A2A Interoperability & Anti-SSRF Invariants", () => {
  it("preserves tool counts and restricts invoke_acp_agent in Plan mode & non-web bots", () => {
    expect(ALL_SOVEREIGN_TOOL_NAMES).toHaveLength(96);
    expect(builtinAgentTools).toHaveLength(99);
    expect(vibeCodeP2AgentTools.map((t) => t.name)).toEqual([
      "discover_instructions",
      "invoke_acp_agent",
    ]);

    expect(isPlanModeToolAllowed("discover_instructions")).toBe(true);
    expect(isPlanModeToolAllowed("invoke_acp_agent")).toBe(false);
    expect(
      isToolPermitted("discover_instructions", { connectors: { system_platform: false } }),
    ).toBe(false);
    expect(isToolPermitted("invoke_acp_agent", { tools: { web_scrape: false } })).toBe(false);
  });

  it("enforces strict fail-closed ACP allowlist & anti-SSRF defense and builds A2A AgentCard", async () => {
    const card = buildRakazoA2AAgentCard({ baseUrl: "https://agents.workspacegroupefloteuil.eu/" });
    expect(card.protocol).toBe("a2a/1.0");
    expect(card.url).toBe("https://agents.workspacegroupefloteuil.eu");
    expect(card.capabilities.surgicalPatching).toBe(true);

    // Fail-closed with empty allowlist
    expect(validateAcpEndpointUrl("https://acp.partner.example/rpc", []).ok).toBe(false);
    // Rejects cloud metadata even if host allowlist check fails/attempts SSRF
    expect(
      validateAcpEndpointUrl("http://169.254.169.254/latest/meta-data", ["169.254.169.254"]).ok,
    ).toBe(false);
    // Rejects HTTP non-loopback
    expect(
      validateAcpEndpointUrl("http://acp.partner.example/rpc", ["acp.partner.example"]).ok,
    ).toBe(false);
    // Allows HTTPS allowlisted host
    expect(
      validateAcpEndpointUrl("https://acp.partner.example/rpc", ["acp.partner.example"]).ok,
    ).toBe(true);

    const blockedRes = await invokeAcpExternalAgent(
      {
        endpointUrl: "https://unlisted.example.org/a2a",
        agentId: "external-codex",
        prompt: "Run check",
        executionMode: "plan",
      },
      { allowlist: [] },
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error).toContain("RAKAZO_ACP_ALLOWLIST");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          result: { message: { parts: [{ type: "text", text: "Analyse ACP terminée" }] } },
        }),
        { status: 200 },
      ),
    );
    try {
      const secretSample = ["sk", "acp-outbound-redact-1234567890abcd"].join("-");
      const okRes = await invokeAcpExternalAgent(
        {
          endpointUrl: "https://acp.partner.example/rpc",
          agentId: "opencode-peer",
          prompt: `Audit with token ${secretSample}`,
          executionMode: "plan",
        },
        { allowlist: ["acp.partner.example"] },
      );
      expect(okRes.ok).toBe(true);
      expect(okRes.output).toContain("Analyse ACP terminée");
      const sentBody = String(fetchSpy.mock.calls[0]?.[1]?.body ?? "");
      expect(sentBody).not.toContain(secretSample);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
