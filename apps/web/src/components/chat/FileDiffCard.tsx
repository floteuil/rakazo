import React, { useState } from "react";

export interface DiffPreviewLine {
  type: "context" | "add" | "remove";
  text: string;
}

export interface FileDiffCardProps {
  path: string;
  additions: number;
  deletions: number;
  previewLines: DiffPreviewLine[];
  snapshotPath: string;
  createdNew?: boolean;
  rolledBack?: boolean;
  onRollback?: () => Promise<void> | void;
}

export function FileDiffCard({
  path,
  additions,
  deletions,
  previewLines,
  snapshotPath,
  createdNew = false,
  rolledBack = false,
  onRollback,
}: FileDiffCardProps) {
  const [expanded, setExpanded] = useState(true);
  const [rollingBack, setRollingBack] = useState(false);
  const [localRolledBack, setLocalRolledBack] = useState(rolledBack);
  const [rollbackError, setRollbackError] = useState<string | null>(null);

  const effectiveRolledBack = rolledBack || localRolledBack;

  async function handleRollback() {
    if (!onRollback || effectiveRolledBack || rollingBack) return;
    setRollingBack(true);
    setRollbackError(null);
    try {
      await onRollback();
      setLocalRolledBack(true);
    } catch (err) {
      setRollbackError(err instanceof Error ? err.message : "Échec de la restauration du fichier.");
    } finally {
      setRollingBack(false);
    }
  }

  return (
    <div
      data-testid="file-diff-card"
      data-snapshot-path={snapshotPath}
      className="my-2 w-full overflow-hidden rounded-xl border border-neutral-800 bg-[#141417] text-sm shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800/80 bg-neutral-900/70 px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
        >
          <span className="truncate font-mono text-[12.5px] font-medium text-[#ECECEE]">
            {path}
          </span>
          {createdNew ? (
            <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              Nouveau
            </span>
          ) : null}
          <span className="shrink-0 font-mono text-[11.5px] text-emerald-400">+{additions}</span>
          <span className="shrink-0 font-mono text-[11.5px] text-rose-400">-{deletions}</span>
        </button>

        <div className="flex items-center gap-2">
          {effectiveRolledBack ? (
            <span
              data-testid="file-diff-rolled-back"
              className="rounded-full bg-neutral-800 px-2.5 py-1 text-[11.5px] font-medium text-neutral-300"
            >
              Restauré ✓
            </span>
          ) : onRollback ? (
            <button
              type="button"
              data-testid="file-diff-rollback-btn"
              disabled={rollingBack}
              onClick={() => void handleRollback()}
              className="rounded-lg border border-neutral-700 bg-neutral-800/80 px-2.5 py-1 text-[12px] font-medium text-[#E9E9EA] transition hover:border-amber-500/50 hover:bg-neutral-800 hover:text-amber-200 disabled:opacity-50 cursor-pointer"
            >
              {rollingBack ? "Restauration…" : "Annuler ce changement"}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={expanded ? "Réduire le diff" : "Afficher le diff"}
            onClick={() => setExpanded((prev) => !prev)}
            className="rounded px-1.5 py-0.5 text-[11px] text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 cursor-pointer"
          >
            {expanded ? "▲" : "▼"}
          </button>
        </div>
      </div>

      {rollbackError ? (
        <div className="border-b border-rose-500/30 bg-rose-950/40 px-3.5 py-1.5 text-[12px] text-rose-300">
          {rollbackError}
        </div>
      ) : null}

      {expanded && previewLines.length > 0 ? (
        <pre className="max-h-64 overflow-x-auto overflow-y-auto px-3 py-2 font-mono text-[12px] leading-[1.45]">
          {previewLines.map((line, index) => {
            const prefix = line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
            const lineClass =
              line.type === "add"
                ? "bg-emerald-950/45 text-emerald-200"
                : line.type === "remove"
                  ? "bg-rose-950/45 text-rose-200"
                  : "text-neutral-400";
            return (
              <div key={index} className={`whitespace-pre px-1.5 rounded-xs ${lineClass}`}>
                <span className="mr-2 select-none opacity-70">{prefix}</span>
                {line.text}
              </div>
            );
          })}
        </pre>
      ) : null}
    </div>
  );
}
