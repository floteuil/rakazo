import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BotGovernancePanels } from "../components/chat/BotGovernancePanels";

describe("Rakazo VibeCode P1 — BotGovernancePanels UI", () => {
  it("renders permission rules & memory decisions counters and header controls cleanly", () => {
    const html = renderToStaticMarkup(
      <BotGovernancePanels
        rules={[
          {
            id: "pr_1",
            toolPattern: "shell",
            argPattern: "pnpm test*",
            effect: "allow",
            scope: "bot",
            createdAt: "2026-12-03T18:00:00Z",
          },
        ]}
        decisions={[
          {
            id: "md_1",
            timestamp: "2026-12-03T18:00:00Z",
            kind: "accepted",
            path: "MEMORY.md",
            summary: "Préférence devis brouillon",
          },
        ]}
        onAddRule={vi.fn(async () => {})}
        onRemoveRule={vi.fn(async () => {})}
        onRefreshDecisions={vi.fn(async () => {})}
      />,
    );

    expect(html).toContain('data-testid="permission-rules-panel"');
    expect(html).toContain('data-testid="memory-decisions-panel"');
    expect(html).toContain("Permissions (Wildcard)");
    expect(html).toContain("Journal d&#x27;audit Mémoire");
  });
});
