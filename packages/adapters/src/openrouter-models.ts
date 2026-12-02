import type { Model, Models } from "@earendil-works/pi-ai";
import {
  OPENROUTER_DEFAULT_MODEL_ID,
  OpenRouterModelIdSchema,
  normalizeOpenRouterModelId,
} from "@rakazo/contracts";

const OPENROUTER_MODELS_API_URL = "https://openrouter.ai/api/v1/models";
const CATALOG_CACHE_TTL_MS = 15 * 60 * 1000;
const CATALOG_FETCH_TIMEOUT_MS = 5_000;

export interface OpenRouterCatalogEntry {
  id: string;
  name: string;
  contextLength?: number;
  maxCompletionTokens?: number;
  promptPricePerMillion?: number;
  completionPricePerMillion?: number;
  supportsPromptCaching: boolean;
  supportsReasoning: boolean;
  supportsImages: boolean;
  isFree: boolean;
}

export interface OpenRouterInspectResult {
  exists: boolean;
  slug: string;
  name?: string;
  contextLength?: number;
  maxCompletionTokens?: number;
  promptPricePerMillion?: number;
  completionPricePerMillion?: number;
  supportsPromptCaching?: boolean;
  isFree?: boolean;
  checkedAt: string;
  error?: string;
}

interface CatalogCacheState {
  fetchedAtMs: number;
  entries: Map<string, OpenRouterCatalogEntry>;
}

let catalogCache: CatalogCacheState | null = null;
let inFlightFetch: Promise<Map<string, OpenRouterCatalogEntry>> | null = null;

function parsePricePerMillion(raw: unknown): number | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Number((parsed * 1_000_000).toFixed(4));
}

function parseRawModelEntry(raw: Record<string, unknown>): OpenRouterCatalogEntry | null {
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;
  const pricing =
    raw.pricing && typeof raw.pricing === "object" ? (raw.pricing as Record<string, unknown>) : {};
  const promptPricePerMillion = parsePricePerMillion(pricing.prompt);
  const completionPricePerMillion = parsePricePerMillion(pricing.completion);
  const cacheReadRaw = pricing.input_cache_read ?? pricing.cache_read;
  const supportsPromptCaching =
    cacheReadRaw !== undefined && cacheReadRaw !== null && String(cacheReadRaw).trim() !== "";

  const supportedParams = Array.isArray(raw.supported_parameters)
    ? raw.supported_parameters.map((p) => String(p).toLowerCase())
    : [];
  const architecture =
    raw.architecture && typeof raw.architecture === "object"
      ? (raw.architecture as Record<string, unknown>)
      : {};
  const inputModalities = Array.isArray(architecture.input_modalities)
    ? architecture.input_modalities.map((m) => String(m).toLowerCase())
    : [];
  const topProvider =
    raw.top_provider && typeof raw.top_provider === "object"
      ? (raw.top_provider as Record<string, unknown>)
      : {};

  const contextLength =
    typeof raw.context_length === "number" && raw.context_length > 0
      ? raw.context_length
      : undefined;
  const maxCompletionTokens =
    typeof topProvider.max_completion_tokens === "number" && topProvider.max_completion_tokens > 0
      ? topProvider.max_completion_tokens
      : undefined;

  return {
    id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
    contextLength,
    maxCompletionTokens,
    promptPricePerMillion,
    completionPricePerMillion,
    supportsPromptCaching,
    supportsReasoning:
      supportedParams.includes("reasoning") || supportedParams.includes("include_reasoning"),
    supportsImages: inputModalities.includes("image"),
    isFree:
      id.endsWith(":free") || (promptPricePerMillion === 0 && completionPricePerMillion === 0),
  };
}

/**
 * Fetches and caches OpenRouter's public `/api/v1/models` metadata map.
 * Never exposes or requires private credentials and degrades gracefully offline.
 */
export async function getOpenRouterCatalogMap(
  forceRefresh = false,
): Promise<Map<string, OpenRouterCatalogEntry>> {
  const now = Date.now();
  if (!forceRefresh && catalogCache && now - catalogCache.fetchedAtMs < CATALOG_CACHE_TTL_MS) {
    return catalogCache.entries;
  }
  if (inFlightFetch) return inFlightFetch;

  inFlightFetch = (async () => {
    try {
      const res = await fetch(OPENROUTER_MODELS_API_URL, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        return catalogCache?.entries ?? new Map();
      }
      const payload = (await res.json()) as { data?: unknown[] };
      const map = new Map<string, OpenRouterCatalogEntry>();
      for (const item of Array.isArray(payload?.data) ? payload.data : []) {
        if (!item || typeof item !== "object") continue;
        const parsed = parseRawModelEntry(item as Record<string, unknown>);
        if (parsed) map.set(parsed.id, parsed);
      }
      if (map.size > 0) {
        catalogCache = { fetchedAtMs: Date.now(), entries: map };
      }
      return catalogCache?.entries ?? map;
    } catch {
      return catalogCache?.entries ?? new Map();
    } finally {
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}

export function getCachedOpenRouterEntry(slug: string): OpenRouterCatalogEntry | undefined {
  const normalized = normalizeOpenRouterModelId(slug);
  if (!normalized || !catalogCache) return undefined;
  return catalogCache.entries.get(normalized);
}

/**
 * Validates and inspects an OpenRouter model slug live against OpenRouter's public catalog.
 */
export async function inspectOpenRouterModel(rawSlug: string): Promise<OpenRouterInspectResult> {
  const checkedAt = new Date().toISOString();
  const parsed = OpenRouterModelIdSchema.safeParse(rawSlug);
  if (!parsed.success) {
    return {
      exists: false,
      slug: String(rawSlug ?? "").trim(),
      checkedAt,
      error: parsed.error.issues[0]?.message ?? "Slug OpenRouter invalide",
    };
  }
  const slug = parsed.data;
  const catalog = await getOpenRouterCatalogMap();
  if (catalog.size === 0) {
    return {
      exists: false,
      slug,
      checkedAt,
      error: "Catalogue OpenRouter temporairement inaccessible ; le slug reste enregistrable.",
    };
  }
  const entry = catalog.get(slug);
  if (!entry) {
    return {
      exists: false,
      slug,
      checkedAt,
      error: `Modèle "${slug}" introuvable sur le catalogue public OpenRouter.`,
    };
  }
  return {
    exists: true,
    slug: entry.id,
    name: entry.name,
    contextLength: entry.contextLength,
    maxCompletionTokens: entry.maxCompletionTokens,
    promptPricePerMillion: entry.promptPricePerMillion,
    completionPricePerMillion: entry.completionPricePerMillion,
    supportsPromptCaching: entry.supportsPromptCaching,
    isFree: entry.isFree,
    checkedAt,
  };
}

/**
 * Resolves a runtime Model descriptor for `@earendil-works/pi-ai` and `PiAiInferenceTransport`.
 * Falls back cleanly to a canonical OpenRouter `openai-completions` descriptor when the
 * requested OpenRouter slug (e.g. `deepseek/deepseek-v4.1-flash-1017` or any new custom slug)
 * is valid but absent from the static bundled `builtinModels()` snapshot.
 */
export function resolveRuntimeModelDescriptor(
  models: Models,
  provider: string,
  modelId: string,
): Model<any> | undefined {
  const builtin =
    models.getModel(provider as any, modelId) ?? models.getModel("openrouter", modelId);
  if (builtin) {
    return builtin;
  }

  if (provider !== "openrouter" && provider !== "scripted") {
    return undefined;
  }

  const parsedSlug = OpenRouterModelIdSchema.safeParse(modelId);
  if (!parsedSlug.success) {
    return undefined;
  }

  const slug = parsedSlug.data;
  const cached = getCachedOpenRouterEntry(slug);
  const template =
    models.getModel("openrouter", OPENROUTER_DEFAULT_MODEL_ID) ??
    ({
      id: OPENROUTER_DEFAULT_MODEL_ID,
      name: OPENROUTER_DEFAULT_MODEL_ID,
      api: "openai-completions",
      baseUrl: "https://openrouter.ai/api/v1",
      provider: "openrouter",
      reasoning: true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 131072,
      maxTokens: 16384,
      compat: { thinkingFormat: "openrouter" },
    } as Model<any>);

  const inputTypes: ("text" | "image")[] = cached?.supportsImages ? ["text", "image"] : ["text"];
  const maxTokens = cached?.maxCompletionTokens ?? Math.min(template.maxTokens ?? 16384, 32768);

  return {
    ...template,
    id: slug,
    name: cached?.name ?? slug,
    provider: "openrouter",
    api: "openai-completions",
    baseUrl: template.baseUrl || "https://openrouter.ai/api/v1",
    reasoning: cached?.supportsReasoning ?? true,
    input: inputTypes,
    contextWindow: cached?.contextLength ?? template.contextWindow ?? 131072,
    maxTokens,
    cost: {
      input: cached?.promptPricePerMillion ?? 0,
      output: cached?.completionPricePerMillion ?? 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    compat: { ...(template as any).compat, thinkingFormat: "openrouter" },
  };
}
