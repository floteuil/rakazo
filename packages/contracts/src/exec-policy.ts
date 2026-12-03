import type { ExecutionMode } from "./domain.js";

/**
 * Moteur de politiques d'exécution granulaire (inspiré d'OpenAI Codex `exec_policy.rs`,
 * Google Gemini CLI `policy/types.ts` et Block Goose `tool_inspection.rs`).
 *
 * Double défense :
 *  1. Blocage permanent des motifs shell destructeurs ou d'exfiltration de secrets.
 *  2. En mode `plan` (lecture seule), interdiction stricte au niveau du moteur de toute
 *     mutation (fichiers, shell modifiant, publications externes, créations CRM/GitHub/WordPress).
 */

export interface PolicyEvaluationResult {
  decision: "allow" | "deny";
  mode: ExecutionMode;
  reasonFr?: string;
  matchedRule?: string;
}

const ALWAYS_BLOCKED_SHELL_PATTERNS: ReadonlyArray<{
  id: string;
  pattern: RegExp;
  reasonFr: string;
}> = [
  {
    id: "destructive_root_rm",
    pattern: /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*\s+)*(?:\/(?:\s|$|\*)|~\/?\*|\.\.)/,
    reasonFr: "Commande destructrice interdite (suppression récursive hors périmètre).",
  },
  {
    id: "disk_wipe_or_mkfs",
    pattern: /\b(?:mkfs(?:\.[a-z0-9]+)?|fdisk|parted|shred)\b|\bdd\b[^;\n]*\bof=\/dev\//i,
    reasonFr: "Opération bas-niveau sur disque ou partition bloquée par politique de sécurité.",
  },
  {
    id: "pipe_to_shell",
    pattern: /\b(?:curl|wget)\b[^|\n]*\|\s*(?:ba|z|k)?sh\b/i,
    reasonFr: "Exécution distante par pipe vers shell (curl/wget | sh) bloquée par politique.",
  },
  {
    id: "privilege_escalation",
    pattern: /(?:^|[;&|]\s*)(?:sudo|su|doas)\b/,
    reasonFr: "Élévation de privilèges (sudo/su) interdite dans le bac à sable.",
  },
  {
    id: "system_power_or_firewall",
    pattern: /(?:^|[;&|]\s*)(?:shutdown|reboot|halt|poweroff|iptables\s+-F|ufw\s+disable)\b/,
    reasonFr: "Modification critique système ou pare-feu interdite.",
  },
  {
    id: "secret_env_dump",
    pattern:
      /(?:^|[;&|]\s*)(?:printenv|env)\b(?:\s|$)|(?:cat|less|more|head|tail|grep|sed|awk)\b[^;\n]*(?:\.env(?:\.|$|\s)|\.ssh\/|id_rsa|id_ed25519)/i,
    reasonFr: "Lecture directe de variables d'environnement secrètes ou clés SSH interdite.",
  },
];

const PLAN_MODE_MUTATING_SHELL_PATTERNS: ReadonlyArray<{
  id: string;
  pattern: RegExp;
  reasonFr: string;
}> = [
  {
    id: "shell_redirection",
    pattern: /(?:^|[^0-9])>{1,2}|(?:\|\s*tee\b)/,
    reasonFr: "Mode Plan (lecture seule) : redirection d'écriture fichier interdite.",
  },
  {
    id: "shell_fs_mutation",
    pattern:
      /(?:^|[;&|]\s*)(?:rm|rmdir|mv|cp|mkdir|touch|chmod|chown|ln|truncate|install|unlink|dd)\b/i,
    reasonFr: "Mode Plan (lecture seule) : mutation de fichiers ou dossiers interdite.",
  },
  {
    id: "shell_inline_inplace_edit",
    pattern: /\bsed\b[^;\n]*\s-i\b|\bperl\b[^;\n]*\s-[a-zA-Z]*i/i,
    reasonFr: "Mode Plan (lecture seule) : édition en place (sed -i / perl -i) interdite.",
  },
  {
    id: "shell_git_mutation",
    pattern:
      /\bgit\s+(?:commit|push|merge|rebase|cherry-pick|reset|checkout|switch|restore|clean|rm|mv|tag|stash\s+(?:pop|apply|drop)|apply|am)\b/i,
    reasonFr: "Mode Plan (lecture seule) : modification Git interdite.",
  },
  {
    id: "shell_package_or_container_mutation",
    pattern:
      /(?:^|[;&|]\s*)(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|remove|rm|update|uninstall|publish)\b|\bpip(?:3)?\s+(?:install|uninstall)\b|\bdocker\s+(?:run|rm|rmi|stop|kill|build|compose\s+up|compose\s+down)\b/i,
    reasonFr:
      "Mode Plan (lecture seule) : installation de paquets ou mutation de conteneur interdite.",
  },
  {
    id: "shell_arbitrary_script_exec",
    pattern: /(?:^|[;&|]\s*)(?:python3?|node|ruby|php|perl|bash|sh|zsh)\s+-(?:c|e)\b/i,
    reasonFr: "Mode Plan (lecture seule) : exécution de script inline arbitraire interdite.",
  },
];

/**
 * Évalue une commande shell selon la politique permanente de sécurité et le mode `act`/`plan`.
 */
export function evaluateShellExecPolicy(
  command: string,
  executionMode: ExecutionMode = "act",
): PolicyEvaluationResult {
  const trimmed = (command ?? "").trim();
  if (!trimmed) {
    return {
      decision: "deny",
      mode: executionMode,
      reasonFr: "Commande vide refusée.",
      matchedRule: "empty_command",
    };
  }

  for (const rule of ALWAYS_BLOCKED_SHELL_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return {
        decision: "deny",
        mode: executionMode,
        reasonFr: rule.reasonFr,
        matchedRule: rule.id,
      };
    }
  }

  if (executionMode === "plan") {
    for (const rule of PLAN_MODE_MUTATING_SHELL_PATTERNS) {
      if (rule.pattern.test(trimmed)) {
        return {
          decision: "deny",
          mode: "plan",
          reasonFr: rule.reasonFr,
          matchedRule: rule.id,
        };
      }
    }
  }

  return { decision: "allow", mode: executionMode };
}

/**
 * Évalue si un outil agent est autorisé dans le mode d'exécution actif (`act` vs `plan`).
 */
export function evaluateToolExecutionPolicy(
  toolName: string,
  args: Record<string, unknown> | undefined,
  executionMode: ExecutionMode,
  isReadOnlyFn: (name: string, toolArgs?: Record<string, unknown>) => boolean,
): PolicyEvaluationResult {
  if (executionMode === "act") {
    if (toolName === "shell") {
      return evaluateShellExecPolicy(String(args?.command ?? args?.cmd ?? ""), "act");
    }
    return { decision: "allow", mode: "act" };
  }

  // En mode PLAN (lecture seule stricte) :
  if (toolName === "shell") {
    return evaluateShellExecPolicy(String(args?.command ?? args?.cmd ?? ""), "plan");
  }

  if (toolName === "code_mode_run") {
    return { decision: "allow", mode: "plan" };
  }

  if (!isReadOnlyFn(toolName, args)) {
    return {
      decision: "deny",
      mode: "plan",
      matchedRule: "plan_readonly_enforcement",
      reasonFr: `Mode Plan actif (lecture seule) : l'outil '${toolName}' implique une modification et est bloqué. Passez sur le mode Act pour exécuter.`,
    };
  }

  return { decision: "allow", mode: "plan" };
}
