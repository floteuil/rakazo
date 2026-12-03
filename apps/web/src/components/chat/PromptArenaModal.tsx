import type { PromptArenaRunInput, PromptArenaRunOutput } from "@rakazo/contracts";
import React, { useEffect, useState } from "react";

export interface PromptArenaModalProps {
  isOpen: boolean;
  initialSystemPrompt: string;
  botName?: string;
  onRunArena: (input: PromptArenaRunInput) => Promise<PromptArenaRunOutput>;
  onApplyPrompt: (systemPrompt: string) => void;
  onClose: () => void;
}

export function PromptArenaModal({
  isOpen,
  initialSystemPrompt,
  botName,
  onRunArena,
  onApplyPrompt,
  onClose,
}: PromptArenaModalProps) {
  const [testPrompt, setTestPrompt] = useState(
    "Prépare un plan d'action structuré en 3 étapes avec vérifications et risques.",
  );
  const [promptA, setPromptA] = useState(initialSystemPrompt);
  const [promptB, setPromptB] = useState(
    `${initialSystemPrompt}\n\nFormat attendu : réponse structurée par sections claires, sans remplissage, avec points de contrôle vérifiables.`,
  );
  const [trackB, setTrackB] = useState<"omniroute_free" | "openrouter">("omniroute_free");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<PromptArenaRunOutput | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPromptA(initialSystemPrompt);
      setPromptB((prev) =>
        prev.trim()
          ? prev
          : `${initialSystemPrompt}\n\nRéponds de façon concise, structurée et actionnable.`,
      );
      setError(null);
    }
  }, [isOpen, initialSystemPrompt]);

  if (!isOpen) return null;

  async function handleRun() {
    if (!testPrompt.trim() || !promptA.trim() || !promptB.trim() || running) return;
    setRunning(true);
    setError(null);
    try {
      const res = await onRunArena({
        testPrompt: testPrompt.trim(),
        candidates: [
          {
            id: "A",
            label: "Variante A (Actuelle · OmniRoute $0)",
            systemPrompt: promptA.trim(),
            track: "omniroute_free",
          },
          {
            id: "B",
            label:
              trackB === "omniroute_free"
                ? "Variante B (Optimisée · OmniRoute $0)"
                : "Variante B (Optimisée · OpenRouter)",
            systemPrompt: promptB.trim(),
            track: trackB,
          },
        ],
      });
      setOutput(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur lors du benchmark Arena.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div
      data-testid="prompt-arena-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5"
    >
      <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-[#2A2A32] bg-[#131316] p-4 sm:p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-[#232328] pb-3">
          <div>
            <h3 className="text-[16px] font-semibold text-[#ECECEE]">
              Prompt Arena (Banc d&apos;Essai A/B) {botName ? `· ${botName}` : ""}
            </h3>
            <p className="text-[12px] text-[#8E8E95]">
              Compare 2 versions d&apos;instructions côte à côte sur latence, tokens et score
              qualité (piste gratuite OmniRoute $0.00 par défaut).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer Arena"
            className="rounded-lg px-2.5 py-1.5 text-[13px] text-[#8E8E95] hover:bg-[#202026] hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <label className="mb-1 block text-[12px] font-medium text-[#B5B5BD]">
              Requête de test identique envoyée aux 2 variantes
            </label>
            <input
              value={testPrompt}
              onChange={(e) => setTestPrompt(e.target.value)}
              className="w-full rounded-xl border border-[#292930] bg-[#19191E] px-3 py-2 text-[13px] text-[#ECECEE] outline-none focus:border-emerald-500/50"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#A8A8B0]">
                Variante A (Instructions actuelles · OmniRoute $0.00)
              </label>
              <textarea
                rows={4}
                value={promptA}
                onChange={(e) => setPromptA(e.target.value)}
                className="w-full rounded-xl border border-[#292930] bg-[#19191E] p-2.5 text-[12.5px] text-[#DFDFE2] outline-none"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-[12px] font-medium text-emerald-300">
                  Variante B (Brouillon candidat)
                </label>
                <select
                  value={trackB}
                  onChange={(e) => setTrackB(e.target.value as "omniroute_free" | "openrouter")}
                  className="rounded-lg border border-[#2C2C33] bg-[#19191E] px-2 py-0.5 text-[11px] text-[#D2D2D8]"
                >
                  <option value="omniroute_free">OmniRoute Gratuit ($0.00)</option>
                  <option value="openrouter">OpenRouter</option>
                </select>
              </div>
              <textarea
                rows={4}
                value={promptB}
                onChange={(e) => setPromptB(e.target.value)}
                className="w-full rounded-xl border border-[#292930] bg-[#19191E] p-2.5 text-[12.5px] text-[#DFDFE2] outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-testid="prompt-arena-run-btn"
              disabled={running || !testPrompt.trim()}
              onClick={() => void handleRun()}
              className="rounded-xl bg-emerald-500/20 border border-emerald-500/40 px-4 py-2 text-[13px] font-medium text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
            >
              {running ? "Comparaison en cours…" : "Lancer le duel A/B"}
            </button>
            {error ? <span className="text-[12.5px] text-rose-400">{error}</span> : null}
          </div>

          {output ? (
            <div
              data-testid="prompt-arena-results"
              className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2"
            >
              {output.results.map((res) => {
                const isWinner = output.winnerCandidateId === res.id;
                const candidateText = res.id === "A" ? promptA : promptB;
                return (
                  <div
                    key={res.id}
                    className={`rounded-xl border p-3 ${
                      isWinner
                        ? "border-emerald-500/50 bg-emerald-950/20"
                        : "border-[#26262C] bg-[#17171B]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-[#ECECEE]">{res.label}</span>
                      {isWinner ? (
                        <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                          Gagnante 🏆
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-2 font-mono text-[11px] text-[#9A9AA3]">
                      <span>Score: {res.score.overall}/100</span>
                      <span>· {res.durationMs}ms</span>
                      <span>· {res.promptTokens + res.completionTokens} tok</span>
                      <span>· {res.isFree ? "$0.00" : res.model}</span>
                    </div>
                    {res.error ? (
                      <div className="mt-2 rounded-lg bg-rose-950/40 p-2 text-[12px] text-rose-300">
                        {res.error}
                      </div>
                    ) : (
                      <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[#111114] p-2.5 text-[12px] leading-relaxed text-[#D8D8DE]">
                        {res.responseText}
                      </pre>
                    )}
                    {res.ok ? (
                      <button
                        type="button"
                        onClick={() => {
                          onApplyPrompt(candidateText);
                          onClose();
                        }}
                        className="mt-2.5 rounded-lg border border-[#32323A] bg-[#212127] px-3 py-1 text-[12px] text-[#ECECEE] hover:bg-[#2B2B33] cursor-pointer"
                      >
                        Adopter ces instructions
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
