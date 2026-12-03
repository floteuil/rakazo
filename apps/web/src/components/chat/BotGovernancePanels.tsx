import type {
  ExecutionMode,
  InboundWebhookMetadata,
  MemoryDecisionEntry,
  PermissionEffect,
  PermissionRule,
} from "@rakazo/contracts";
import React, { useState } from "react";

export interface BotGovernancePanelsProps {
  rules: readonly PermissionRule[];
  decisions: readonly MemoryDecisionEntry[];
  decisionsLoading?: boolean;
  webhookConfig?: InboundWebhookMetadata;
  webhookTriggerPath?: string;
  onAddRule: (input: {
    toolPattern: string;
    argPattern?: string;
    effect: PermissionEffect;
    scope: "bot" | "thread";
  }) => Promise<void>;
  onRemoveRule: (ruleId: string) => Promise<void>;
  onRefreshDecisions?: () => Promise<void>;
  onConfigureWebhook?: (input: {
    enabled: boolean;
    rotateSecret?: boolean;
    defaultMode?: ExecutionMode;
  }) => Promise<{ newSecret?: string }>;
}

const DECISION_BADGE: Record<MemoryDecisionEntry["kind"], { label: string; badgeClass: string }> = {
  accepted: {
    label: "Acceptée",
    badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  duplicate_skipped: {
    label: "Doublon évité",
    badgeClass: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  secret_rejected: {
    label: "Secret bloqué",
    badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
  safety_rejected: {
    label: "Rejet sécurité",
    badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  evicted_lru: {
    label: "Archivée LRU",
    badgeClass: "bg-neutral-700/60 text-neutral-300 border-neutral-600/40",
  },
};

const EFFECT_BADGE: Record<PermissionEffect, { label: string; cls: string }> = {
  allow: {
    label: "Autoriser",
    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  ask: {
    label: "Demander",
    cls: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  deny: {
    label: "Bloquer",
    cls: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
};

export function BotGovernancePanels({
  rules,
  decisions,
  decisionsLoading = false,
  webhookConfig,
  webhookTriggerPath,
  onAddRule,
  onRemoveRule,
  onRefreshDecisions,
  onConfigureWebhook,
}: BotGovernancePanelsProps) {
  const [rulesOpen, setRulesOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [webhookOpen, setWebhookOpen] = useState(false);
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);
  const [webhookSaving, setWebhookSaving] = useState(false);
  const [toolPattern, setToolPattern] = useState("");
  const [argPattern, setArgPattern] = useState("");
  const [effect, setEffect] = useState<PermissionEffect>("allow");
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submitRule(input: {
    toolPattern: string;
    argPattern?: string;
    effect: PermissionEffect;
    scope: "bot" | "thread";
  }) {
    if (!input.toolPattern.trim() || submitting) return;
    setSubmitting(true);
    setRuleError(null);
    try {
      await onAddRule(input);
      setToolPattern("");
      setArgPattern("");
    } catch (err) {
      setRuleError(err instanceof Error ? err.message : "Impossible d'ajouter la règle.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mt-6 space-y-3 border-t border-[#26262A] pt-5">
      {/* P1-A : Règles de gouvernance Wildcard */}
      <div
        data-testid="permission-rules-panel"
        className="rounded-xl border border-[#26262A] bg-[#141417]"
      >
        <button
          type="button"
          onClick={() => setRulesOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-3.5 py-2.5 text-left cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <span className="text-[13.5px] font-medium text-[#ECECEE]">
              Règles d&apos;exécution &amp; Permissions (Wildcard)
            </span>
            <span className="rounded-full bg-[#222227] px-2 py-0.5 text-[11px] text-[#A8A8AD]">
              {rules.length}
            </span>
          </div>
          <span className="text-[11px] text-[#85858A]">{rulesOpen ? "▲" : "▼"}</span>
        </button>

        {rulesOpen ? (
          <div className="border-t border-[#232327] px-3.5 py-3 space-y-3">
            <p className="text-[12px] text-[#85858A]">
              Les blocages critiques (lecture de <code>.env</code>, <code>rm -rf /</code>,{" "}
              <code>bash -c</code>, mode <code>Plan</code>) restent toujours prioritaires.
            </p>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  void submitRule({
                    toolPattern: "shell",
                    argPattern: "pnpm test*",
                    effect: "allow",
                    scope: "bot",
                  })
                }
                className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
              >
                + Autoriser <code>pnpm test*</code>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  void submitRule({
                    toolPattern: "odoo_*",
                    effect: "ask",
                    scope: "bot",
                  })
                }
                className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300 hover:bg-amber-500/20 cursor-pointer"
              >
                + Demander sur <code>odoo_*</code>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  void submitRule({
                    toolPattern: "postiz_*",
                    effect: "ask",
                    scope: "bot",
                  })
                }
                className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300 hover:bg-amber-500/20 cursor-pointer"
              >
                + Demander sur <code>postiz_*</code>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                value={toolPattern}
                onChange={(e) => setToolPattern(e.target.value)}
                placeholder="Outil ou glob (ex: github_*)"
                className="min-w-[140px] flex-1 rounded-lg border border-[#2C2C32] bg-[#19191D] px-2.5 py-1.5 text-[12.5px] text-[#ECECEE] placeholder-[#68686F] outline-none"
              />
              <input
                value={argPattern}
                onChange={(e) => setArgPattern(e.target.value)}
                placeholder="Filtre argument optionnel (ex: src/**)"
                className="min-w-[140px] flex-1 rounded-lg border border-[#2C2C32] bg-[#19191D] px-2.5 py-1.5 text-[12.5px] text-[#ECECEE] placeholder-[#68686F] outline-none"
              />
              <select
                value={effect}
                onChange={(e) => setEffect(e.target.value as PermissionEffect)}
                className="rounded-lg border border-[#2C2C32] bg-[#19191D] px-2 py-1.5 text-[12.5px] text-[#ECECEE] outline-none"
              >
                <option value="allow">Autoriser</option>
                <option value="ask">Demander</option>
                <option value="deny">Bloquer</option>
              </select>
              <button
                type="button"
                disabled={submitting || !toolPattern.trim()}
                onClick={() =>
                  void submitRule({
                    toolPattern: toolPattern.trim(),
                    ...(argPattern.trim() ? { argPattern: argPattern.trim() } : {}),
                    effect,
                    scope: "bot",
                  })
                }
                className="rounded-lg bg-[#E9E9EA] px-3 py-1.5 text-[12px] font-medium text-[#17171A] disabled:opacity-40 cursor-pointer"
              >
                Ajouter
              </button>
            </div>

            {ruleError ? <p className="text-[12px] text-rose-400">{ruleError}</p> : null}

            {rules.length === 0 ? (
              <p className="text-[12px] text-[#78787E]">Aucune règle personnalisée définie.</p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {rules.map((rule) => {
                  const meta = EFFECT_BADGE[rule.effect];
                  return (
                    <div
                      key={rule.id}
                      data-testid="permission-rule-item"
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#232327] bg-[#19191D] px-2.5 py-1.5 text-[12px]"
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${meta.cls}`}
                        >
                          {meta.label}
                        </span>
                        <code className="text-[#ECECEE]">{rule.toolPattern}</code>
                        {rule.argPattern ? (
                          <code className="text-[#85858A]">({rule.argPattern})</code>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        aria-label={`Supprimer la règle ${rule.toolPattern}`}
                        onClick={() => void onRemoveRule(rule.id)}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[#85858A] hover:bg-[#26262C] hover:text-rose-300 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* P1-B : Journal d'audit des décisions mémoire */}
      <div
        data-testid="memory-decisions-panel"
        className="rounded-xl border border-[#26262A] bg-[#141417]"
      >
        <button
          type="button"
          onClick={() => setAuditOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-3.5 py-2.5 text-left cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <span className="text-[13.5px] font-medium text-[#ECECEE]">
              Journal d&apos;audit Mémoire
            </span>
            <span className="rounded-full bg-[#222227] px-2 py-0.5 text-[11px] text-[#A8A8AD]">
              {decisions.length}
            </span>
          </div>
          <span className="text-[11px] text-[#85858A]">{auditOpen ? "▲" : "▼"}</span>
        </button>

        {auditOpen ? (
          <div className="border-t border-[#232327] px-3.5 py-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] text-[#85858A]">
                Trace les mémorisations acceptées, doublons ignorés et rejets de sécurité.
              </span>
              {onRefreshDecisions ? (
                <button
                  type="button"
                  disabled={decisionsLoading}
                  onClick={() => void onRefreshDecisions()}
                  className="shrink-0 rounded-lg border border-[#2C2C32] px-2 py-1 text-[11.5px] text-[#C9C9CE] hover:bg-[#1E1E24] cursor-pointer"
                >
                  {decisionsLoading ? "Chargement…" : "Actualiser"}
                </button>
              ) : null}
            </div>

            {decisions.length === 0 ? (
              <p className="text-[12px] text-[#78787E]">
                Aucune décision mémoire enregistrée pour le moment.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-52 overflow-y-auto">
                {decisions.map((entry) => {
                  const meta = DECISION_BADGE[entry.kind];
                  return (
                    <div
                      key={entry.id}
                      data-testid="memory-decision-item"
                      className="rounded-lg border border-[#232327] bg-[#19191D] px-2.5 py-2 text-[12px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        <span className="truncate font-mono text-[11px] text-[#78787E]">
                          {entry.path}
                        </span>
                      </div>
                      <div className="mt-1 text-[#DFDFE2]">{entry.summary}</div>
                      {entry.reasonFr ? (
                        <div className="mt-0.5 text-[11px] text-[#85858A]">{entry.reasonFr}</div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* P3-A : Webhook Entrant Signé HMAC-SHA256 */}
      {webhookConfig && onConfigureWebhook ? (
        <div
          data-testid="inbound-webhook-panel"
          className="rounded-xl border border-[#26262A] bg-[#141417]"
        >
          <button
            type="button"
            onClick={() => setWebhookOpen((prev) => !prev)}
            className="flex w-full items-center justify-between px-3.5 py-2.5 text-left cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-medium text-[#ECECEE]">
                Webhook Entrant Signé (HMAC · n8n / Windmill)
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                  webhookConfig.enabled
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-[#222227] text-[#8E8E95]"
                }`}
              >
                {webhookConfig.enabled ? "Actif" : "Inactif"}
              </span>
            </div>
            <span className="text-[11px] text-[#85858A]">{webhookOpen ? "▲" : "▼"}</span>
          </button>

          {webhookOpen ? (
            <div className="border-t border-[#232327] px-3.5 py-3 space-y-2.5 text-[12px]">
              <p className="text-[#85858A]">
                Permet à n8n, Windmill ou GitHub de réveiller cet agent par{" "}
                <code>POST {webhookTriggerPath}</code> avec signature{" "}
                <code>X-Rakazo-Signature: t=&lt;unix&gt;,v1=&lt;hmac_sha256&gt;</code>.
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={webhookSaving}
                  onClick={() => {
                    setWebhookSaving(true);
                    void onConfigureWebhook({ enabled: !webhookConfig.enabled })
                      .then((res) => {
                        if (res.newSecret) setRevealedWebhookSecret(res.newSecret);
                      })
                      .finally(() => setWebhookSaving(false));
                  }}
                  className={`rounded-lg border px-3 py-1 font-medium cursor-pointer disabled:opacity-50 ${
                    webhookConfig.enabled
                      ? "border-rose-500/35 bg-rose-500/15 text-rose-200"
                      : "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                  }`}
                >
                  {webhookConfig.enabled
                    ? "Désactiver le webhook"
                    : "Activer + Générer la clé HMAC"}
                </button>
                <button
                  type="button"
                  disabled={webhookSaving}
                  onClick={() => {
                    setWebhookSaving(true);
                    void onConfigureWebhook({ enabled: true, rotateSecret: true })
                      .then((res) => {
                        if (res.newSecret) setRevealedWebhookSecret(res.newSecret);
                      })
                      .finally(() => setWebhookSaving(false));
                  }}
                  className="rounded-lg border border-[#2E2E36] bg-[#1C1C22] px-3 py-1 text-[#D4D4DC] hover:bg-[#24242C] cursor-pointer disabled:opacity-50"
                >
                  Régénérer la clé HMAC
                </button>
              </div>

              {webhookConfig.secretPrefix ? (
                <div className="text-[#9A9AA3]">
                  Clé active : <code className="text-[#ECECEE]">{webhookConfig.secretPrefix}</code>{" "}
                  (stockée chiffrée AES-256-GCM sur le serveur)
                </div>
              ) : null}

              {revealedWebhookSecret ? (
                <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-2.5 text-amber-200">
                  <div className="font-medium">
                    Secret HMAC (affiché 1 seule fois — copiez-le maintenant) :
                  </div>
                  <code className="mt-1 block break-all font-mono text-[11.5px] text-white">
                    {revealedWebhookSecret}
                  </code>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
