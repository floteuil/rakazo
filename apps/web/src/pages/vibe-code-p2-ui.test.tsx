import { SOVEREIGN_WORKFLOW_RECIPES } from "@rakazo/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SlashRecipePopover } from "../components/chat/SlashRecipePopover";
import { Composer } from "./Shell";

describe("Rakazo VibeCode P2 — SlashRecipePopover & Composer UI", () => {
  it("renders built-in slash commands and filters by query cleanly", () => {
    const allHtml = renderToStaticMarkup(
      <SlashRecipePopover
        query=""
        recipes={SOVEREIGN_WORKFLOW_RECIPES}
        onApplyRecipe={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(allHtml).toContain('data-testid="slash-recipe-popover"');
    expect(allHtml).toContain("/plan-arch");
    expect(allHtml).toContain("/review-diff");
    expect(allHtml).toContain("/fix-chirurgical");
    expect(allHtml).toContain("/audit-seo");
    expect(allHtml).toContain("/cr-reunion");

    const filteredHtml = renderToStaticMarkup(
      <SlashRecipePopover
        query="seo"
        recipes={SOVEREIGN_WORKFLOW_RECIPES}
        onApplyRecipe={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(filteredHtml).toContain("/audit-seo");
    expect(filteredHtml).not.toContain("/fix-chirurgical");
  });

  it("renders quick '/' slash trigger button inside Composer alongside attachments", () => {
    const html = renderToStaticMarkup(
      <Composer
        activeName="Jarvis"
        executionMode="act"
        onToggleExecutionMode={vi.fn(async () => {})}
        running={false}
        pendingAttachments={[]}
        attachmentNotice={null}
        sendError={null}
        dictationError={null}
        sending={false}
        fileInputRef={{ current: null }}
        onAttachmentPick={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSend={vi.fn(async () => {})}
        onStop={vi.fn(async () => {})}
        dictating={false}
        transcribe={false}
        onDictateStart={vi.fn()}
        onDictateStop={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="slash-recipe-trigger"');
    expect(html).toContain('data-testid="execution-mode-bar"');
  });
});
