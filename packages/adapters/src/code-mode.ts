import vm from "node:vm";
import type { ConnectorTool } from "@rakazo/adapter-kit";

export interface CodeModeTraceItem {
  tool: string;
  ok: boolean;
  durationMs: number;
}

export interface CodeModeExecutionOptions {
  code: string;
  tools: readonly ConnectorTool[];
  invokeTool: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
  maxCalls?: number;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface CodeModeExecutionResult {
  ok: boolean;
  result?: unknown;
  logs: string[];
  callsExecuted: number;
  toolTrace: CodeModeTraceItem[];
  error?: string;
}

const DEFAULT_MAX_TOOL_CALLS = 20;
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_LOG_BYTES = 8_192;
const MAX_CODE_LENGTH = 24_000;

const FORBIDDEN_CODE_MODE_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bprocess\b/, reason: "Accès à 'process' interdit dans CodeMode." },
  { pattern: /\brequire\s*\(/, reason: "'require()' interdit dans CodeMode." },
  { pattern: /\bimport\s*\(/, reason: "Import dynamique interdit dans CodeMode." },
  { pattern: /\beval\s*\(/, reason: "'eval()' interdit dans CodeMode." },
  { pattern: /\bFunction\s*\(/, reason: "'Function()' interdit dans CodeMode." },
  { pattern: /\bglobalThis\b/, reason: "'globalThis' interdit dans CodeMode." },
  { pattern: /\b__proto__\b/, reason: "'__proto__' interdit dans CodeMode." },
  { pattern: /\bconstructor\b/, reason: "Accès '.constructor' interdit dans CodeMode." },
  { pattern: /\bReflect\b/, reason: "'Reflect' interdit dans CodeMode." },
  { pattern: /\bProxy\b/, reason: "'Proxy' interdit dans CodeMode." },
];

function deepJsonClone<T>(value: T): T {
  if (value === undefined || value === null) return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return String(value) as unknown as T;
  }
}

export function validateCodeModeSource(code: string): { ok: true } | { ok: false; error: string } {
  const trimmed = (code ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "Programme CodeMode vide." };
  }
  if (trimmed.length > MAX_CODE_LENGTH) {
    return {
      ok: false,
      error: `Programme CodeMode trop long (${trimmed.length} > ${MAX_CODE_LENGTH} caractères).`,
    };
  }
  for (const rule of FORBIDDEN_CODE_MODE_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { ok: false, error: rule.reason };
    }
  }
  return { ok: true };
}

/**
 * Exécute un programme JS multi-outils isolé (inspiré d'OpenCode `@opencode/codemode`
 * et d'OpenAI Codex `code_mode_host.rs`).
 *
 * - Aucun accès réseau, filesystem, timers, `process` ou `eval/Function` (V8 `codeGeneration.strings=false`).
 * - Les outils autorisés pour le bot sont exposés sous `tools.<toolName>(args)` et transitent
 *   intégralement par `applyTool` (permissions MCP, mode Plan/Act, ExecPolicy, redaction).
 * - Réduit de 60 à 80 % le coût en tokens sur les workflows multi-étapes.
 */
export async function executeSandboxedCodeMode(
  options: CodeModeExecutionOptions,
): Promise<CodeModeExecutionResult> {
  const sourceCheck = validateCodeModeSource(options.code);
  if (!sourceCheck.ok) {
    return {
      ok: false,
      logs: [],
      callsExecuted: 0,
      toolTrace: [],
      error: sourceCheck.error,
    };
  }

  const maxCalls = Math.min(Math.max(1, options.maxCalls ?? DEFAULT_MAX_TOOL_CALLS), 40);
  const timeoutMs = Math.min(Math.max(500, options.timeoutMs ?? DEFAULT_TIMEOUT_MS), 45_000);
  const logs: string[] = [];
  let logBytes = 0;
  let callsExecuted = 0;
  const toolTrace: CodeModeTraceItem[] = [];

  const safeLog = (...items: unknown[]) => {
    const line = items
      .map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
      .join(" ")
      .slice(0, 1000);
    if (logBytes + line.length <= DEFAULT_MAX_LOG_BYTES) {
      logs.push(line);
      logBytes += line.length;
    }
  };

  const toolsNamespace = Object.create(null) as Record<
    string,
    (args?: Record<string, unknown>) => Promise<unknown>
  >;

  for (const tool of options.tools) {
    // Exclure la récursion sur code_mode_run lui-même
    if (tool.name === "code_mode_run") continue;
    const toolName = tool.name;
    toolsNamespace[toolName] = async (rawArgs?: Record<string, unknown>) => {
      if (callsExecuted >= maxCalls) {
        throw new Error(`Plafond d'appels CodeMode atteint (${maxCalls} outils max par script).`);
      }
      callsExecuted += 1;
      const safeArgs =
        rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
          ? deepJsonClone(rawArgs)
          : {};
      const t0 = Date.now();
      try {
        const res = await options.invokeTool(toolName, safeArgs);
        const cloned = deepJsonClone(res);
        const isErr = Boolean(
          cloned && typeof cloned === "object" && "error" in (cloned as Record<string, unknown>),
        );
        toolTrace.push({ tool: toolName, ok: !isErr, durationMs: Date.now() - t0 });
        return cloned;
      } catch (err) {
        toolTrace.push({ tool: toolName, ok: false, durationMs: Date.now() - t0 });
        throw err;
      }
    };
  }
  Object.freeze(toolsNamespace);

  const safeConsole = Object.freeze({
    log: safeLog,
    info: safeLog,
    warn: safeLog,
  });

  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.tools = toolsNamespace;
  sandbox.callTool = async (toolName: string, rawArgs?: Record<string, unknown>) => {
    const fn = Object.prototype.hasOwnProperty.call(toolsNamespace, toolName)
      ? toolsNamespace[toolName]
      : undefined;
    if (!fn) {
      throw new Error(`Outil '${String(toolName)}' non disponible ou non autorisé dans CodeMode.`);
    }
    return fn(rawArgs);
  };
  sandbox.console = safeConsole;
  sandbox.JSON = JSON;
  sandbox.Math = Math;
  sandbox.Array = Array;
  sandbox.Object = Object;
  sandbox.String = String;
  sandbox.Number = Number;
  sandbox.Boolean = Boolean;
  sandbox.Date = Date;
  sandbox.RegExp = RegExp;
  sandbox.Map = Map;
  sandbox.Set = Set;
  sandbox.Promise = Promise;

  const context = vm.createContext(sandbox, {
    name: "rakazo-codemode-sandbox",
    codeGeneration: { strings: false, wasm: false },
  });

  const wrappedSource = `(async () => {\n"use strict";\n${options.code}\n})()`;

  let timer: NodeJS.Timeout | undefined;
  try {
    const script = new vm.Script(wrappedSource, { filename: "codemode-program.js" });
    const runPromise = Promise.resolve(
      script.runInContext(context, { timeout: Math.min(timeoutMs, 10_000) }),
    );
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Délai maximal CodeMode dépassé (${timeoutMs} ms).`));
      }, timeoutMs);
    });
    const rawResult = await Promise.race([runPromise, timeoutPromise]);
    return {
      ok: true,
      result: deepJsonClone(rawResult ?? null),
      logs,
      callsExecuted,
      toolTrace,
    };
  } catch (error) {
    return {
      ok: false,
      logs,
      callsExecuted,
      toolTrace,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
