import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BotGovernancePanels } from "../components/chat/BotGovernancePanels";
import { PromptArenaModal } from "../components/chat/PromptArenaModal";

describe("Rakazo VibeCode P3 — PromptArenaModal & InboundWebhookPanel UI", () => {
  it("renders PromptArenaModal A/B comparison inputs cleanly when open", () => {
    const html = renderToStaticMarkup(
      <PromptArenaModal
        isOpen={true}
        initialSystemPrompt="Tu es Jarvis, assistant technique rigoureux."
        botName="Jarvis"
        onRunArena={vi.fn(async () => ({
          testPrompt: "Test",
          winnerCandidateId: "B",
          results: [],
        }))}
        onApplyPrompt={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="prompt-arena-modal"');
    expect(html).toContain("Prompt Arena");
    expect(html).toContain("Jarvis");
    expect(html).toContain("Variante A");
    expect(html).toContain("Variante B");
    expect(html).toContain("OmniRoute Gratuit ($0.00)");
    expect(html).toContain('data-testid="prompt-arena-run-btn"');
  });

  it("does not render PromptArenaModal markup when closed", () => {
    const html = renderToStaticMarkup(
      <PromptArenaModal
        isOpen={false}
        initialSystemPrompt="Prompt"
        onRunArena={vi.fn(async () => ({
          testPrompt: "Test",
          winnerCandidateId: null,
          results: [],
        }))}
        onApplyPrompt={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(html).toBe("");
  });

  it("renders Inbound Webhook HMAC status panel inside BotGovernancePanels", () => {
    const activeHtml = renderToStaticMarkup(
      <BotGovernancePanels
        rules={[]}
        decisions={[]}
        onAddRule={vi.fn(async () => {})}
        onRemoveRule={vi.fn(async () => {})}
        webhookTriggerPath="/api/webhooks/trigger/bot-jarvis-1"
        webhookConfig={{
          enabled: true,
          secretPrefix: "rk_whk_abcd1234...",
          defaultMode: "plan",
          allowedSources: ["n8n", "windmill"],
          rateLimitPerMinute: 15,
        }}
        onConfigureWebhook={vi.fn(async () => ({
          newSecret: undefined,
        }))}
      />,
    );

    expect(activeHtml).toContain('data-testid="inbound-webhook-panel"');
    expect(activeHtml).toContain("Webhook Entrant Signé (HMAC · n8n / Windmill)");
    expect(activeHtml).toContain("Actif");
  });
});
