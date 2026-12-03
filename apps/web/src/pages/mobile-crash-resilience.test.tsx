import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ChatMarkdown, MAX_STREAMING_MARKDOWN_AST_CHARS } from "@rakazo/chat-ui/web";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  isTransientDomMutationError,
  MAX_TOOL_ACCORDION_PREVIEW_CHARS,
  ResilientErrorBoundary,
  ToolActivityAccordion,
} from "../components/chat";

describe("Rakazo Mobile Crash Resilience & Anti-Black-Screen Guards", () => {
  it("detects Chrome Android translate/extension DOM mutation errors accurately", () => {
    expect(
      isTransientDomMutationError(
        new Error(
          "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
        ),
      ),
    ).toBe(true);
    expect(
      isTransientDomMutationError(
        new Error("NotFoundError: Failed to execute 'insertBefore' on 'Node'"),
      ),
    ).toBe(true);
    expect(isTransientDomMutationError(new Error("Network timeout"))).toBe(false);
  });

  it("renders normal children cleanly and renders recoverable fallback UI instead of black screen on error", () => {
    const healthyHtml = renderToStaticMarkup(
      <ResilientErrorBoundary variant="message">
        <div>Contenu sain</div>
      </ResilientErrorBoundary>,
    );
    expect(healthyHtml).toContain("Contenu sain");

    // Simulate captured React error state via getDerivedStateFromError on both variants
    const derived = ResilientErrorBoundary.getDerivedStateFromError(
      new Error("Failed to execute 'removeChild' on 'Node'"),
    );
    expect(derived.error?.message).toContain("removeChild");

    const msgBoundary = new ResilientErrorBoundary({
      variant: "message",
      fallbackText: "Voici le texte lisible de l'agent Jarvis.",
      onError: vi.fn(),
      children: <div>Boom</div>,
    });
    msgBoundary.state = {
      error: new Error("Failed to execute 'removeChild' on 'Node'"),
      autoRetryCount: 1,
      renderEpoch: 1,
    };
    const msgFallbackHtml = renderToStaticMarkup(<>{msgBoundary.render()}</>);
    expect(msgFallbackHtml).toContain('data-testid="message-error-boundary"');
    expect(msgFallbackHtml).toContain("Rendu simplifié appliqué");
    expect(msgFallbackHtml).toContain("Voici le texte lisible de l&#x27;agent Jarvis.");
    expect(msgFallbackHtml).toContain('data-testid="message-error-retry-btn"');

    const appBoundary = new ResilientErrorBoundary({
      variant: "app",
      children: <div>App</div>,
    });
    appBoundary.state = {
      error: new Error("Render crash"),
      autoRetryCount: 0,
      renderEpoch: 0,
    };
    const appFallbackHtml = renderToStaticMarkup(<>{appBoundary.render()}</>);
    expect(appFallbackHtml).toContain('data-testid="app-error-boundary"');
    expect(appFallbackHtml).toContain("Affichage interrompu sans perte de données");
    expect(appFallbackHtml).toContain('data-testid="app-error-retry-btn"');
  });

  it("protects streaming ChatMarkdown against auto-translate DOM corruption and >40KB AST freeze", () => {
    const normalHtml = renderToStaticMarkup(
      <ChatMarkdown streaming>Bonjour **Jarvis**</ChatMarkdown>,
    );
    expect(normalHtml).toContain('translate="no"');
    expect(normalHtml).toContain("notranslate");
    expect(normalHtml).not.toContain('data-testid="chat-markdown-streaming-guard"');

    const hugeText = "A".repeat(MAX_STREAMING_MARKDOWN_AST_CHARS + 500);
    const guardedHtml = renderToStaticMarkup(<ChatMarkdown streaming>{hugeText}</ChatMarkdown>);
    expect(guardedHtml).toContain('data-testid="chat-markdown-streaming-guard"');
    expect(guardedHtml).toContain("Réponse longue en streaming");

    // Once streaming completes, full Markdown renders cleanly
    const finishedHtml = renderToStaticMarkup(
      <ChatMarkdown streaming={false}>{"# Titre\n\nContenu terminé"}</ChatMarkdown>,
    );
    expect(finishedHtml).toContain("<h1>Titre</h1>");
  });

  it("truncates oversized ToolActivityAccordion payloads (>24KB) on initial mobile expand", () => {
    const giantOutput = "Z".repeat(MAX_TOOL_ACCORDION_PREVIEW_CHARS + 2048);
    const html = renderToStaticMarkup(
      <ToolActivityAccordion
        toolName="web_scrape"
        status="completed"
        result={giantOutput}
        defaultExpanded={true}
      />,
    );
    expect(html).toContain('data-testid="tool-result-expand-btn"');
    expect(html).toContain("Afficher tout");
    expect(html).toContain("tronqué pour protéger la fluidité mobile");
  });

  it("sets French root language and notranslate meta in apps/web/index.html", () => {
    const html = readFileSync(resolve(process.cwd(), "apps/web/index.html"), "utf8");
    expect(html).toContain('lang="fr"');
    expect(html).toContain('translate="no"');
    expect(html).toContain('<meta name="google" content="notranslate" />');
  });
});
