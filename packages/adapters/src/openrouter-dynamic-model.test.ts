import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it, vi } from "vitest";
import {
  BotInferenceConfigSchema,
  OPENROUTER_DEEPSEEK_MODEL_ID,
  OPENROUTER_DEFAULT_MODEL_ID,
  OPENROUTER_PRESET_MODELS,
  OpenRouterModelIdSchema,
  normalizeOpenRouterModelId,
  resolveBotOpenRouterModelId,
  resolveMemoryBudget,
} from "@rakazo/contracts";
import {
  asymmetricCompactAgentMessages,
  extractBotInferenceConfig,
  inspectOpenRouterModel,
  resolveRuntimeModelDescriptor,
} from "./index.js";

describe("OpenRouter Dynamic Per-Bot Model System", () => {
  it("exposes both default presets (OSS 120B and DeepSeek v4.1 Flash)", () => {
    expect(OPENROUTER_DEFAULT_MODEL_ID).toBe("openai/gpt-oss-120b");
    expect(OPENROUTER_DEEPSEEK_MODEL_ID).toBe("deepseek/deepseek-v4.1-flash-1017");
    expect(OPENROUTER_PRESET_MODELS.map((p) => p.id)).toEqual([
      "openai/gpt-oss-120b",
      "deepseek/deepseek-v4.1-flash-1017",
    ]);
  });

  it("maintains 100% backward compatibility on BotInferenceConfigSchema without model", () => {
    const legacyPremium = BotInferenceConfigSchema.parse({});
    expect(legacyPremium).toEqual({ mode: "premium", tags: [] });
    expect(resolveBotOpenRouterModelId(legacyPremium)).toBe("openai/gpt-oss-120b");

    const legacyFree = BotInferenceConfigSchema.parse({ mode: "free", tags: ["reasoning"] });
    expect(legacyFree).toEqual({ mode: "free", tags: ["reasoning"] });
  });

  it("accepts presets and valid custom OpenRouter slugs, while rejecting malicious/invalid slugs", () => {
    const validSlugs = [
      "openai/gpt-oss-120b",
      "deepseek/deepseek-v4.1-flash-1017",
      "anthropic/claude-sonnet-4",
      "google/gemini-2.5-pro",
      "qwen/qwen3-coder:free",
    ];
    for (const slug of validSlugs) {
      expect(OpenRouterModelIdSchema.safeParse(slug).success).toBe(true);
      expect(normalizeOpenRouterModelId(`  ${slug}  `)).toBe(slug);
    }

    const invalidSlugs = [
      "",
      "gpt-oss-120b",
      "../etc/passwd",
      "openai/gpt-4?api_key=leak",
      "https://evil.com/model",
      "openai/model with spaces",
      "openai/<script>",
      `openai/${"a".repeat(190)}`,
    ];
    for (const bad of invalidSlugs) {
      expect(OpenRouterModelIdSchema.safeParse(bad).success).toBe(false);
      expect(normalizeOpenRouterModelId(bad)).toBeUndefined();
    }
  });

  it("strictly strips model overrides when bot mode is 'free' (OmniRoute Zero-Cost invariant)", () => {
    const extractedFree = extractBotInferenceConfig({
      metadata: {
        inference: {
          mode: "free",
          tags: ["reasoning", "writing"],
          model: "anthropic/claude-opus-4",
        },
      },
    });
    expect(extractedFree).toEqual({
      mode: "free",
      tags: ["reasoning", "writing"],
    });
    expect(resolveBotOpenRouterModelId(extractedFree)).toBe("openai/gpt-oss-120b");

    const extractedPremium = extractBotInferenceConfig({
      metadata: {
        inference: {
          mode: "premium",
          tags: [],
          model: "deepseek/deepseek-v4.1-flash-1017",
        },
      },
    });
    expect(extractedPremium).toEqual({
      mode: "premium",
      tags: [],
      model: "deepseek/deepseek-v4.1-flash-1017",
    });
  });

  it("dynamically synthesizes OpenRouter descriptors for models absent from pi-ai static catalog", () => {
    const models = builtinModels();

    const oss = resolveRuntimeModelDescriptor(models, "openrouter", "openai/gpt-oss-120b");
    expect(oss).toBeDefined();
    expect(oss?.id).toBe("openai/gpt-oss-120b");

    // Not in pi-ai's static catalog, must still resolve cleanly as OpenRouter openai-completions
    const ds = resolveRuntimeModelDescriptor(
      models,
      "openrouter",
      "deepseek/deepseek-v4.1-flash-1017",
    );
    expect(ds).toBeDefined();
    expect(ds?.provider).toBe("openrouter");
    expect(ds?.api).toBe("openai-completions");
    expect(ds?.id).toBe("deepseek/deepseek-v4.1-flash-1017");
    expect(ds?.baseUrl).toBe("https://openrouter.ai/api/v1");

    const customFuture = resolveRuntimeModelDescriptor(models, "openrouter", "x-ai/grok-9-ultra");
    expect(customFuture).toBeDefined();
    expect(customFuture?.id).toBe("x-ai/grok-9-ultra");

    const invalid = resolveRuntimeModelDescriptor(models, "openrouter", "../bad/slug?x=1");
    expect(invalid).toBeUndefined();
  });

  it("maps DeepSeek and Claude OpenRouter slugs to calibrated memory budget profiles", () => {
    expect(resolveMemoryBudget("openai/gpt-oss-120b").id).toBe("gpt-oss-120b");
    expect(resolveMemoryBudget("deepseek/deepseek-v4.1-flash-1017").id).toBe("deepseek");
    expect(resolveMemoryBudget("anthropic/claude-sonnet-4").id).toBe("claude");
  });

  it("applies asymmetric compaction to long AgentMessage histories (>50) while protecting user messages & hot prefix cache", () => {
    const shortHistory: any[] = Array.from({ length: 12 }, (_, i) =>
      i % 2 === 0
        ? { role: "user", content: `Question ${i}`, timestamp: i }
        : {
            role: "toolResult",
            toolCallId: `tc-${i}`,
            toolName: "web_search",
            content: [{ type: "text", text: "X".repeat(1500) }],
            isError: false,
            timestamp: i,
          },
    );
    const shortRes = asymmetricCompactAgentMessages(shortHistory);
    expect(shortRes).toBe(shortHistory);

    const longHistory: any[] = Array.from({ length: 60 }, (_, i) =>
      i % 3 === 0
        ? { role: "user", content: `Important user instruction ${i}`, timestamp: i }
        : i % 3 === 1
          ? {
              role: "toolResult",
              toolCallId: `tc-${i}`,
              toolName: "web_scrape",
              content: [{ type: "text", text: "DATA ".repeat(400) }],
              isError: false,
              timestamp: i,
            }
          : {
              role: "assistant",
              content: [{ type: "text", text: "LONG ".repeat(300) }],
              timestamp: i,
            },
    );

    const compacted = asymmetricCompactAgentMessages(longHistory, {
      maxMessages: 50,
      protectTailCount: 10,
      maxMiddleChars: 500,
    });

    // User messages preserved 100% verbatim
    for (let i = 0; i < 60; i += 3) {
      expect((compacted[i] as any)?.content).toBe(`Important user instruction ${i}`);
    }
    // Tail 10 messages preserved intact
    expect(((compacted[58] as any)?.content?.[0] as any)?.text?.length).toBeGreaterThan(1000);
    // Middle toolResult compacted cleanly
    expect(((compacted[1] as any)?.content?.[0] as any)?.text).toContain(
      "[Résultat d'outil antérieur compacté]",
    );
  });

  it("inspectOpenRouterModel rejects invalid slugs cleanly without hitting network", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await inspectOpenRouterModel("invalid-slug-no-slash");
    expect(res.exists).toBe(false);
    expect(res.error).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
