import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OPENROUTER_DEEPSEEK_MODEL_ID, OPENROUTER_DEFAULT_MODEL_ID } from "@rakazo/contracts";
import { IntelligenceSelector } from "./Shell";

describe("IntelligenceSelector OpenRouter 3-Choice Dynamic UI", () => {
  it("renders all 3 OpenRouter options (OSS 120B, DeepSeek V4.1, Custom Slug) and token optimization banner", () => {
    const html = renderToStaticMarkup(
      <IntelligenceSelector
        inferenceMode="premium"
        usageTags={[]}
        openRouterModel={OPENROUTER_DEFAULT_MODEL_ID}
        onChangeMode={vi.fn()}
        onToggleTag={vi.fn()}
        onChangeOpenRouterModel={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="openrouter-model-selector"');
    expect(html).toContain('data-testid="openrouter-preset-oss"');
    expect(html).toContain('data-testid="openrouter-preset-deepseek"');
    expect(html).toContain('data-testid="openrouter-preset-custom"');
    expect(html).toContain("openai/gpt-oss-120b");
    expect(html).toContain("deepseek/deepseek-v4.1-flash-1017");
    expect(html).toContain('data-testid="openrouter-optimizations-bar"');
    expect(html).toContain("OpenRouter (OSS 120B)");
  });

  it("highlights DeepSeek V4.1 Flash cleanly when selected retroactively on an existing bot", () => {
    const html = renderToStaticMarkup(
      <IntelligenceSelector
        inferenceMode="premium"
        usageTags={[]}
        openRouterModel={OPENROUTER_DEEPSEEK_MODEL_ID}
        onChangeMode={vi.fn()}
        onToggleTag={vi.fn()}
        onChangeOpenRouterModel={vi.fn()}
      />,
    );

    expect(html).toContain("OpenRouter · DeepSeek V4.1");
    expect(html).toContain("OpenRouter (DeepSeek V4.1)");
  });

  it("renders custom OpenRouter slug input pre-filled for unreferenced models on desktop and mobile", () => {
    const html = renderToStaticMarkup(
      <IntelligenceSelector
        inferenceMode="premium"
        usageTags={[]}
        openRouterModel="anthropic/claude-sonnet-4"
        onChangeMode={vi.fn()}
        onToggleTag={vi.fn()}
        onChangeOpenRouterModel={vi.fn()}
        viewportWidth={375}
      />,
    );

    expect(html).toContain('data-testid="openrouter-custom-slug-input"');
    expect(html).toContain('value="anthropic/claude-sonnet-4"');
    expect(html).toContain('data-testid="openrouter-inspect-btn"');
    // Mobile anti-zoom & touch targets
    expect(html).toContain("text-[16px]");
    expect(html).toContain("min-h-[44px]");
  });

  it("hides OpenRouter model options and displays strictly OmniRoute free tags when mode is 'free'", () => {
    const html = renderToStaticMarkup(
      <IntelligenceSelector
        inferenceMode="free"
        usageTags={["reasoning"]}
        openRouterModel={OPENROUTER_DEEPSEEK_MODEL_ID}
        onChangeMode={vi.fn()}
        onToggleTag={vi.fn()}
        onChangeOpenRouterModel={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="usage-tags-container"');
    expect(html).not.toContain('data-testid="openrouter-model-selector"');
    expect(html).toContain("100% Gratuit &amp; Zéro-Coût");
  });
});
