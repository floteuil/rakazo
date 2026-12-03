import { rpc } from "./rpc";

const MAX_REPORTS_PER_MINUTE = 5;
let installed = false;
let windowStartMs = 0;
let sentInWindow = 0;

function shouldThrottleOrIgnore(message: string): boolean {
  if (!message) return true;
  if (/ResizeObserver loop|AbortError|NetworkError when attempting to fetch/i.test(message)) {
    return true;
  }
  const now = Date.now();
  if (now - windowStartMs > 60_000) {
    windowStartMs = now;
    sentInWindow = 0;
  }
  if (sentInWindow >= MAX_REPORTS_PER_MINUTE) {
    return true;
  }
  sentInWindow += 1;
  return false;
}

/**
 * Envoie une exception UI assainie vers la Boîte Noire serveur sans saturer le réseau.
 */
export function reportClientDiagnosticError(input: {
  code: string;
  title: string;
  message: string;
  stack?: string;
}): void {
  if (typeof window === "undefined" || shouldThrottleOrIgnore(input.message)) return;
  void rpc.diagnostics
    .reportClientError({
      code: input.code,
      title: input.title.slice(0, 120),
      message: input.message,
      stack: input.stack,
      route: window.location?.pathname,
      userAgent: navigator.userAgent?.slice(0, 200),
    })
    .catch(() => undefined);
}

/**
 * Installs lightweight global browser crash traps (mobile Safari/Chrome & desktop)
 * so uncaught UI exceptions and unhandled promise rejections are captured in the
 * server-side Rakazo Flight Recorder for instant AI diagnosis.
 */
export function installClientDiagnosticsTrap(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (event) => {
    const message =
      event.error instanceof Error ? event.error.message : String(event.message || "");
    reportClientDiagnosticError({
      code: "CLIENT_WINDOW_ERROR",
      title: `Exception UI : ${message}`,
      message,
      stack: event.error instanceof Error ? event.error.stack : undefined,
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const message = reason instanceof Error ? reason.message : String(reason || "");
    reportClientDiagnosticError({
      code: "CLIENT_UNHANDLED_REJECTION",
      title: `Promesse non gérée : ${message}`,
      message,
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });
}
