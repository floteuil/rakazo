import React, { Component, type ErrorInfo, type ReactNode } from "react";

export interface ResilientErrorBoundaryProps {
  children: ReactNode;
  variant?: "app" | "message";
  resetKey?: string | number;
  fallbackText?: string;
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface ResilientErrorBoundaryState {
  error: Error | null;
  autoRetryCount: number;
  renderEpoch: number;
}

const MAX_TRANSIENT_AUTO_RETRIES = 1;

/**
 * Détecte les erreurs DOM transitoires provoquées sur mobile par la traduction automatique
 * ou une extension navigateur pendant le streaming (`removeChild`, `insertBefore`).
 */
export function isTransientDomMutationError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /removeChild|insertBefore|appendChild|NotFoundError/i.test(msg);
}

/**
 * Pare-chocs React multi-niveaux (application complète + par message) empêchant tout
 * écran noir complet en cas d'exception de rendu mobile ou desktop.
 */
export class ResilientErrorBoundary extends Component<
  ResilientErrorBoundaryProps,
  ResilientErrorBoundaryState
> {
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  public override state: ResilientErrorBoundaryState = {
    error: null,
    autoRetryCount: 0,
    renderEpoch: 0,
  };

  public static getDerivedStateFromError(error: Error): Partial<ResilientErrorBoundaryState> {
    return { error };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);

    if (
      isTransientDomMutationError(error) &&
      this.state.autoRetryCount < MAX_TRANSIENT_AUTO_RETRIES &&
      this.retryTimer === null
    ) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.setState((prev) => ({
          error: null,
          autoRetryCount: prev.autoRetryCount + 1,
          renderEpoch: prev.renderEpoch + 1,
        }));
      }, 0);
    }
  }

  public override componentDidUpdate(prevProps: ResilientErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, autoRetryCount: 0, renderEpoch: this.state.renderEpoch + 1 });
    }
  }

  public override componentWillUnmount(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private handleManualReset = (): void => {
    this.setState((prev) => ({
      error: null,
      autoRetryCount: 0,
      renderEpoch: prev.renderEpoch + 1,
    }));
  };

  public override render(): ReactNode {
    const { error, renderEpoch } = this.state;
    const { children, variant = "message", fallbackText } = this.props;

    if (!error) {
      return <React.Fragment key={renderEpoch}>{children}</React.Fragment>;
    }

    if (variant === "app") {
      return (
        <div
          data-testid="app-error-boundary"
          className="flex min-h-full w-full items-center justify-center bg-[#09090B] px-4 py-8 text-[#ECECEE]"
        >
          <div className="w-full max-w-md rounded-2xl border border-[#27272E] bg-[#131317] p-6 shadow-2xl">
            <div className="text-[16px] font-semibold text-white">
              Affichage interrompu sans perte de données
            </div>
            <p className="mt-2 text-[13.5px] leading-relaxed text-[#A1A1AA]">
              Le navigateur a rencontré une erreur d&apos;affichage pendant une tâche complexe. Vos
              conversations et agents en cours sur le serveur restent intacts.
            </p>
            <div className="mt-3 rounded-lg bg-[#0C0C0F] px-3 py-2 font-mono text-[11.5px] text-rose-300 break-words">
              {error.message || "Erreur de rendu React"}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="app-error-retry-btn"
                onClick={this.handleManualReset}
                className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-[13px] font-medium text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
              >
                Réafficher l&apos;interface
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-xl border border-[#2D2D35] bg-[#1B1B21] px-4 py-2 text-[13px] text-[#D4D4D8] hover:bg-[#23232A] cursor-pointer"
              >
                Recharger la page
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        data-testid="message-error-boundary"
        className="w-full max-w-[98%] sm:max-w-[88%] md:max-w-[78%] lg:max-w-[74%] rounded-[18px] border border-amber-500/30 bg-[#17171B] px-4 py-3 text-[13.5px] text-[#E4E4E7]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-amber-300">
            Rendu simplifié appliqué (protection anti-crash mobile)
          </span>
          <button
            type="button"
            data-testid="message-error-retry-btn"
            onClick={this.handleManualReset}
            className="rounded-lg border border-[#2E2E36] bg-[#202026] px-2.5 py-1 text-[12px] text-[#ECECEE] hover:bg-[#2A2A32] cursor-pointer"
          >
            Réessayer l&apos;affichage riche
          </button>
        </div>
        {fallbackText?.trim() ? (
          <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[#101013] p-2.5 font-sans text-[13.5px] leading-relaxed text-[#D4D4D8]">
            {fallbackText}
          </pre>
        ) : null}
      </div>
    );
  }
}
