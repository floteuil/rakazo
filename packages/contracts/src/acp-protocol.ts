import * as z from "zod";
import { ExecutionModeSchema } from "./domain.js";

/**
 * Contrats d'interopérabilité ACP / A2A (inspirés d'OpenHands Agent Canvas
 * et Google Gemini CLI `a2a-server`).
 *
 * - Définit l'AgentCard A2A standardisé exposant les capacités publiques souveraines.
 * - Verrouille strictement tout appel sortant par liste blanche d'hôtes (`RAKAZO_ACP_ALLOWLIST`)
 *   et contrôle anti-SSRF (interdiction métadonnées cloud & IPs privées hors allowlist explicite).
 */

export const A2AAgentSkillSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
});

export const A2AAgentCardSchema = z.object({
  name: z.string(),
  version: z.string(),
  description: z.string(),
  protocol: z.literal("a2a/1.0"),
  url: z.string(),
  capabilities: z.object({
    planActModes: z.boolean(),
    surgicalPatching: z.boolean(),
    codeModeSandbox: z.boolean(),
    workflowRecipes: z.boolean(),
    streaming: z.boolean(),
  }),
  skills: z.array(A2AAgentSkillSummarySchema),
});
export type A2AAgentCard = z.infer<typeof A2AAgentCardSchema>;

export const AcpExternalInvokeRequestSchema = z.object({
  endpointUrl: z.string().url(),
  agentId: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(12000),
  executionMode: ExecutionModeSchema.default("plan"),
  timeoutMs: z.number().int().min(1000).max(45000).optional(),
});
export type AcpExternalInvokeRequest = z.infer<typeof AcpExternalInvokeRequestSchema>;

export const AcpExternalInvokeResultSchema = z.object({
  ok: z.boolean(),
  endpointHost: z.string().optional(),
  agentId: z.string(),
  output: z.string().optional(),
  error: z.string().optional(),
  durationMs: z.number().nonnegative(),
});
export type AcpExternalInvokeResult = z.infer<typeof AcpExternalInvokeResultSchema>;

const PRIVATE_OR_METADATA_HOST_PATTERNS: readonly RegExp[] = [
  /^169\.254\./,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^localhost$/i,
  /^10\./,
  /^192\.168\./,
  /^172\.(?:1[6-9]|2\d|3[0-1])\./,
  /^::1$/,
  /^fc00:|^fd00:/i,
];

/**
 * Valide une URL d'agent ACP/A2A externe :
 * - Liste blanche obligatoire (`allowedHosts` issu de `RAKAZO_ACP_ALLOWLIST`).
 * - Protocole `https:` exigé (ou `http://localhost` / `http://127.0.0.1` uniquement si présent
 *   explicitement dans `allowedHosts`).
 * - Anti-SSRF strict sur IPs privées et métadonnées cloud (`169.254.169.254`).
 */
export function validateAcpEndpointUrl(
  rawUrl: string,
  allowedHosts: readonly string[],
): { ok: true; url: URL; host: string } | { ok: false; error: string } {
  const normalizedAllowlist = allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);

  if (normalizedAllowlist.length === 0) {
    return {
      ok: false,
      error:
        "Passerelle ACP externe désactivée : aucune origine autorisée dans RAKAZO_ACP_ALLOWLIST.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "URL d'agent ACP invalide." };
  }

  const hostname = parsed.hostname.toLowerCase();
  const hostWithPort = parsed.host.toLowerCase();
  const inAllowlist =
    normalizedAllowlist.includes(hostname) || normalizedAllowlist.includes(hostWithPort);

  if (!inAllowlist) {
    return {
      ok: false,
      error: `Hôte ACP '${hostWithPort}' non autorisé par RAKAZO_ACP_ALLOWLIST.`,
    };
  }

  const isLoopback = hostname === "localhost" || hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    return {
      ok: false,
      error: "Le protocole ACP exige HTTPS (sauf loopback explicitement autorisé).",
    };
  }

  if (!isLoopback && PRIVATE_OR_METADATA_HOST_PATTERNS.some((rx) => rx.test(hostname))) {
    return {
      ok: false,
      error: `Adresse IP privée ou métadonnées cloud ('${hostname}') bloquée par anti-SSRF.`,
    };
  }

  return { ok: true, url: parsed, host: hostWithPort };
}

export function buildRakazoA2AAgentCard(params: {
  baseUrl?: string;
  version?: string;
}): A2AAgentCard {
  const cleanUrl = (params.baseUrl || "https://agents.workspacegroupefloteuil.eu").replace(
    /\/+$/,
    "",
  );
  return {
    name: "Rakazo Sovereign Agent Platform",
    version: params.version ?? "1.2.0",
    description:
      "Plateforme d'agents autonomes souveraine avec garde-fous Plan/Act, édition chirurgicale avec rollback, CodeMode isolé et recettes structurées.",
    protocol: "a2a/1.0",
    url: cleanUrl,
    capabilities: {
      planActModes: true,
      surgicalPatching: true,
      codeModeSandbox: true,
      workflowRecipes: true,
      streaming: true,
    },
    skills: [
      {
        id: "plan-architecture",
        name: "Plan & Architecture Audit",
        description: "Cartographie symbolique lecture seule (repo_map) et plan d'exécution sûr.",
      },
      {
        id: "surgical-code-editing",
        name: "Surgical Editing & 1-Click Rollback",
        description: "Patchs ancrés avec hash de ligne, snapshots pré-édition et rollback.",
      },
      {
        id: "sovereign-enterprise-orchestration",
        name: "Enterprise MCP & CodeMode",
        description: "Orchestration multi-outils isolée sur connecteurs souverains RGPD.",
      },
    ],
  };
}
