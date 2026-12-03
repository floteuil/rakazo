import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FileDiffCard } from "../components/chat/FileDiffCard";
import { Composer } from "./Shell";

describe("Rakazo VibeCode P0 — FileDiffCard & Plan/Act Composer UI", () => {
  it("renders FileDiffCard with additions, deletions, preview lines, and 1-click rollback action", () => {
    const html = renderToStaticMarkup(
      <FileDiffCard
        path="src/auth.ts"
        additions={2}
        deletions={1}
        snapshotPath=".rakazo/snapshots/run1/123.json"
        createdNew={false}
        previewLines={[
          { type: "context", text: "export function verify() {" },
          { type: "remove", text: "  return false;" },
          { type: "add", text: "  return true;" },
          { type: "add", text: "}" },
        ]}
        onRollback={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="file-diff-card"');
    expect(html).toContain("src/auth.ts");
    expect(html).toContain("+2");
    expect(html).toContain("-1");
    expect(html).toContain("Annuler ce changement");
    expect(html).toContain("return true;");
  });

  it("renders Nouveau and Restauré badges appropriately on FileDiffCard", () => {
    const html = renderToStaticMarkup(
      <FileDiffCard
        path="src/new-feature.ts"
        additions={5}
        deletions={0}
        snapshotPath=".rakazo/snapshots/run1/456.json"
        createdNew
        rolledBack
        previewLines={[{ type: "add", text: "export const ok = true;" }]}
        onRollback={vi.fn()}
      />,
    );

    expect(html).toContain("Nouveau");
    expect(html).toContain('data-testid="file-diff-rolled-back"');
    expect(html).toContain("Restauré ✓");
    expect(html).not.toContain("Annuler ce changement");
  });

  it("renders Plan / Act 1-tap toggle above the Composer when onToggleExecutionMode is provided", () => {
    const html = renderToStaticMarkup(
      <Composer
        activeName="Jarvis"
        executionMode="plan"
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

    expect(html).toContain('data-testid="execution-mode-bar"');
    expect(html).toContain('data-testid="execution-mode-act"');
    expect(html).toContain('data-testid="execution-mode-plan"');
    expect(html).toContain("Lecture seule stricte");
  });
});
