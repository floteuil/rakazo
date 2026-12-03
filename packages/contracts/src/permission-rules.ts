import * as z from "zod";
import type { ExecutionMode } from "./domain.js";
import { evaluateToolExecutionPolicy } from "./exec-policy.js";
import {
  offersStandingRule,
  resolveToolApprovalStatus,
  type StandingRule,
} from "./standing-rules.js";

/**
 * Moteur de gouvernance composable `ToolInspectionManager` & Règles Wildcard (`PermissionRules`)
 * (inspiré d'OpenCode `permission.ts`/`managed-policy.ts`, Codex `exec_policy.rs`,
 * Gemini CLI `policy/types.ts` et Goose `tool_inspection.rs`).
 *
 * Ordre d'évaluation strict (du plus contraignant au plus permissif) :
 *  1. Garde permanente `ExecPolicy` + verrouillage `Plan (Lecture seule)` — non contournable.
 *  2. Listes explicites `declinedTools` / `handledByPersonTools`.
 *  3. Règles wildcard utilisateur (`deny` prioritaire sur `ask` prioritaire sur `allow`,
 *     règles de discussion `thread` prioritaires sur `bot`).
 *  4. Blocage Codex d'auto-approbation (`isBannedAutoApproveTarget`) : même avec un wildcard
 *     `allow`, les préfixes dangereux (`bash -c`, `python -c`, `rm `, `git push`, `sudo`, outils
 *     critiques) exigent toujours une validation explicite ou restent bloqués.
 *  5. Garde historique `requireApprovalTools` + `StandingRule[]`.
 */

export const PermissionEffectSchema = z.enum(["allow", "deny", "ask"]);
export type PermissionEffect = z.infer<typeof PermissionEffectSchema>;

export const PermissionRuleScopeSchema = z.enum(["bot", "thread"]);
export type PermissionRuleScope = z.infer<typeof PermissionRuleScopeSchema>;

export const PermissionRuleSchema = z.object({
  id: z.string().min(1).max(64),
  toolPattern: z.string().trim().min(1).max(120),
  argPattern: z.string().trim().max(240).optional(),
  effect: PermissionEffectSchema,
  scope: PermissionRuleScopeSchema.default("bot"),
  threadId: z.string().optional(),
  createdAt: z.string(),
  reason: z.string().max(240).optional(),
});
export type PermissionRule = z.infer<typeof PermissionRuleSchema>;

export interface ToolInspectionResult {
  decision: "allow" | "deny" | "ask";
  source:
    | "exec_policy"
    | "plan_mode"
    | "declined"
    | "handled_by_person"
    | "permission_rule"
    | "banned_auto_approve"
    | "standing_rule"
    | "default";
  reasonFr?: string;
  matchedRuleId?: string;
  suggestedRulePattern?: string;
  handledByPerson?: boolean;
}

const BANNED_AUTO_APPROVE_SHELL_PREFIXES: readonly RegExp[] = [
  /(?:^|[;&|]\s*)(?:ba|z|k)?sh\s+-(?:c|l)\b/i,
  /(?:^|[;&|]\s*)(?:python3?|node|ruby|php|perl)\s+-(?:c|e)\b/i,
  /(?:^|[;&|]\s*)(?:rm|rmdir|unlink|shred|truncate)\b/i,
  /(?:^|[;&|]\s*)(?:chmod|chown)\b/i,
  /\bgit\s+(?:push|reset|clean|rebase|force)\b/i,
  /\b(?:npm|pnpm|yarn|bun)\s+publish\b/i,
  /(?:^|[;&|]\s*)(?:curl|wget)\b/i,
];

/**
 * Match glob sûr sans ReDoS (*, **, ?), insensible à la casse.
 */
export function matchGlobPattern(pattern: string, value: string): boolean {
  const cleanPattern = (pattern ?? "").trim().toLowerCase();
  const cleanValue = (value ?? "").trim().toLowerCase();
  if (!cleanPattern) return false;
  if (cleanPattern === "*" || cleanPattern === "**") return true;

  // Convertir le glob en tokens simples et utiliser DP bornée pour garantir O(P*V)
  const p = cleanPattern.replace(/\*\*+/g, "*");
  const m = p.length;
  const n = cleanValue.length;
  if (m > 256 || n > 2048) {
    return cleanValue.includes(p.replace(/\*/g, ""));
  }

  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 1; i <= m; i += 1) {
    curr.fill(0);
    const pch = p[i - 1]!;
    if (pch === "*") {
      let seenTrue = false;
      for (let j = 0; j <= n; j += 1) {
        if (prev[j] === 1) seenTrue = true;
        if (seenTrue) curr[j] = 1;
      }
    } else {
      for (let j = 1; j <= n; j += 1) {
        if (prev[j - 1] === 1 && (pch === "?" || pch === cleanValue[j - 1])) {
          curr[j] = 1;
        }
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

export function extractPrimaryToolArgument(
  toolName: string,
  args?: Record<string, unknown>,
): string {
  if (!args) return "";
  if (toolName === "shell") {
    return String(args.command ?? args.cmd ?? "").trim();
  }
  if (typeof args.path === "string" && args.path.trim()) {
    return args.path.trim();
  }
  if (typeof args.url === "string" && args.url.trim()) {
    return args.url.trim();
  }
  try {
    return JSON.stringify(args).slice(0, 300);
  } catch {
    return "";
  }
}

/**
 * Empêche toute règle wildcard permissive (`allow`) d'approuver aveuglément des actions critiques
 * ou commandes inline opaques (`bash -c`, `python -c`, `rm`, `git push`, `odoo_post_invoice`, etc.).
 */
export function isBannedAutoApproveTarget(
  toolName: string,
  args?: Record<string, unknown>,
): boolean {
  if (!offersStandingRule(toolName)) {
    return true;
  }
  if (toolName === "shell") {
    const cmd = String(args?.command ?? args?.cmd ?? "").trim();
    if (!cmd) return true;
    return BANNED_AUTO_APPROVE_SHELL_PREFIXES.some((rx) => rx.test(cmd));
  }
  return false;
}

export function extractBotPermissionRules(
  botMetadata?: Record<string, unknown> | null,
): PermissionRule[] {
  const raw = botMetadata?.permissionRules;
  if (!Array.isArray(raw)) return [];
  const rules: PermissionRule[] = [];
  for (const item of raw) {
    const parsed = PermissionRuleSchema.safeParse(item);
    if (parsed.success) {
      rules.push(parsed.data);
    }
  }
  return rules;
}

export function evaluateToolPermissionPipeline(input: {
  toolName: string;
  args?: Record<string, unknown>;
  executionMode: ExecutionMode;
  isReadOnlyFn: (name: string, toolArgs?: Record<string, unknown>) => boolean;
  permissionRules?: readonly PermissionRule[];
  standingRules?: readonly StandingRule[];
  requireApprovalTools?: ReadonlySet<string>;
  declinedTools?: ReadonlySet<string>;
  handledByPersonTools?: ReadonlySet<string>;
  agentId?: string;
  threadId?: string;
}): ToolInspectionResult {
  const { toolName, args, executionMode, isReadOnlyFn } = input;
  const lowerTool = toolName.toLowerCase();

  // 1. ExecPolicy permanent + Plan Mode (non contournable)
  const execPolicy = evaluateToolExecutionPolicy(toolName, args, executionMode, isReadOnlyFn);
  if (execPolicy.decision === "deny") {
    return {
      decision: "deny",
      source: execPolicy.matchedRule === "plan_readonly_enforcement" ? "plan_mode" : "exec_policy",
      reasonFr: execPolicy.reasonFr,
      matchedRuleId: execPolicy.matchedRule,
    };
  }

  // 2. Préférences utilisateur explicites (refus / délégué)
  if (input.declinedTools?.has(lowerTool)) {
    return {
      decision: "deny",
      source: "declined",
    };
  }
  if (input.handledByPersonTools?.has(lowerTool)) {
    return {
      decision: "allow",
      source: "handled_by_person",
      handledByPerson: true,
    };
  }

  // 3. Règles Wildcard composables (`permissionRules`)
  const primaryArg = extractPrimaryToolArgument(toolName, args);
  const applicableRules = (input.permissionRules ?? []).filter((rule) => {
    if (
      rule.scope === "thread" &&
      rule.threadId &&
      input.threadId &&
      rule.threadId !== input.threadId
    ) {
      return false;
    }
    if (rule.scope === "thread" && rule.threadId && !input.threadId) {
      return false;
    }
    if (!matchGlobPattern(rule.toolPattern, toolName)) {
      return false;
    }
    if (rule.argPattern && !matchGlobPattern(rule.argPattern, primaryArg)) {
      return false;
    }
    return true;
  });

  // Precedence: explicit deny > thread rules > bot rules, and within same specificity deny > ask > allow
  const priorityScore = (r: PermissionRule) => {
    const effectWeight = r.effect === "deny" ? 30 : r.effect === "ask" ? 20 : 10;
    const scopeWeight = r.scope === "thread" ? 5 : 0;
    return effectWeight + scopeWeight;
  };
  applicableRules.sort((a, b) => priorityScore(b) - priorityScore(a));

  const topRule = applicableRules[0];
  if (topRule) {
    if (topRule.effect === "deny") {
      return {
        decision: "deny",
        source: "permission_rule",
        matchedRuleId: topRule.id,
        reasonFr:
          topRule.reason ??
          `Outil '${toolName}' bloqué par la règle de permission '${topRule.toolPattern}'.`,
      };
    }
    if (topRule.effect === "ask") {
      return {
        decision: "ask",
        source: "permission_rule",
        matchedRuleId: topRule.id,
        suggestedRulePattern: primaryArg ? `${toolName}:${primaryArg}` : toolName,
        reasonFr:
          topRule.reason ??
          `Validation humaine requise pour '${toolName}' (règle '${topRule.toolPattern}').`,
      };
    }
    if (topRule.effect === "allow") {
      if (isBannedAutoApproveTarget(toolName, args)) {
        return {
          decision: "ask",
          source: "banned_auto_approve",
          matchedRuleId: topRule.id,
          suggestedRulePattern: toolName,
          reasonFr: `Par sécurité (Codex ExecPolicy), '${toolName}' avec ces arguments ne peut pas être auto-approuvé silencieusement.`,
        };
      }
      return {
        decision: "allow",
        source: "permission_rule",
        matchedRuleId: topRule.id,
      };
    }
  }

  // 4. Compatibilité ascendante avec requireApprovalTools + StandingRules
  if (input.requireApprovalTools?.has(lowerTool)) {
    const approval = resolveToolApprovalStatus(input.standingRules ?? [], toolName, {
      threadId: input.threadId,
      agentId: input.agentId,
    });
    if (approval === "needs_approval") {
      return {
        decision: "ask",
        source: "standing_rule",
        suggestedRulePattern: toolName,
        reasonFr: `Approbation humaine requise pour '${toolName}'. Utilisez une demande explicite ou autorisez-le dans les règles de l'agent.`,
      };
    }
  }

  return {
    decision: "allow",
    source: "default",
  };
}
