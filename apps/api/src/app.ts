import { rm } from "node:fs/promises";
import { RPCHandler } from "@orpc/server/fetch";
import {
  type JobPublisher,
  type RealtimeFanout,
  runContinueJob,
  type SandboxProvider,
} from "@rakazo/adapter-kit";
import {
  collectDeploymentSecretValues,
  type ComposioProvider,
  createBackgroundJobHandlers,
  createConnectorStack,
  createJobReconciler,
  createRunExecutor,
  createRunSandbox,
  type DestinationEmulator,
  destroyBot,
  EncryptedSecretStore,
  ExpoPushProvider,
  GraphileJobPublisher,
  InMemoryJobQueue,
  InMemoryRealtimeFanout,
  isComposioEnabled,
  LocalAgentHomeStore,
  LocalArtifactStore,
  PiAgentRuntime,
  PiOAuthLogins,
  PostgresRealtimeFanout,
  pushTokenPath,
  recordDiagnosticIncident,
  ScriptedAgentRuntime,
  verifyInboundWebhookSignature,
} from "@rakazo/adapters";
import {
  blockedAuthPaths,
  createAuth,
  evaluateCsrfRequestSafety,
  extractSpoofProofClientIp,
  globalAuthIntrusionShield,
  HARDENED_CSP_HEADER,
  isHttpsProductionOrigin,
  isSensitiveAuthMutation,
  maskIpForAudit,
} from "@rakazo/auth";
import {
  buildInboundWebhookPrompt,
  extractBotInboundWebhookMetadata,
  InboundWebhookPayloadSchema,
  WEBHOOK_MAX_BODY_BYTES,
} from "@rakazo/contracts";
import { createDb, createThreadEvents, type PrismaClient, requireMembership } from "@rakazo/db";
import { MarkdownMemoryStore } from "@rakazo/memory";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { type AppEnv, loadEnv } from "./env.js";
import { createRouter } from "./router.js";
import { mountVoiceHttpRoutes } from "./voice.js";

export interface AppHandles {
  app: Hono;
  prisma: PrismaClient;
  jobs: JobPublisher;
  sandbox: SandboxProvider;
  connector: DestinationEmulator;
  composio?: ComposioProvider;
  executor: ReturnType<typeof createRunExecutor>;
  stop: () => Promise<void>;
}

export async function createApp(
  overrides: Partial<AppEnv> & {
    prisma?: PrismaClient;
    realtime?: RealtimeFanout;
    composio?: ComposioProvider;
  } = {},
): Promise<AppHandles> {
  const {
    prisma: prismaOverride,
    realtime: realtimeOverride,
    composio: composioOverride,
    ...envOverrides
  } = overrides;
  const env = { ...loadEnv(process.env), ...envOverrides };
  const created = prismaOverride
    ? { prisma: prismaOverride, pool: undefined }
    : createDb(env.databaseUrl);
  const { prisma } = created;
  created.pool?.on("error", () => undefined);
  const realtime =
    realtimeOverride ??
    (created.pool
      ? new PostgresRealtimeFanout({
          connectionString: env.realtimeDatabaseUrl,
          publisher: created.pool,
        })
      : new InMemoryRealtimeFanout());
  const events = createThreadEvents(prisma, realtime);
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: { id: "default" },
    update: {},
  });

  const jobKind = env.wakeupDriver;
  const inMemoryJobs = jobKind === "memory" ? new InMemoryJobQueue() : undefined;
  const jobs = inMemoryJobs ?? new GraphileJobPublisher(env.databaseUrl);
  const sandbox: SandboxProvider = createRunSandbox(env.sandboxProvider, {
    supervisorUrl: env.sandboxSupervisorUrl,
    supervisorToken: env.sandboxSupervisorToken,
    e2bApiKey: env.e2bApiKey,
    daytonaApiKey: env.daytonaApiKey,
    daytonaApiUrl: env.daytonaApiUrl,
    daytonaTarget: env.daytonaTarget,
    boxApiKey: env.boxApiKey,
    boxApiUrl: env.boxApiUrl,
    dataDir: env.dataDir,
    prisma,
  });
  const secrets = new EncryptedSecretStore(env.encryptionKey);
  const oauthLogins = new PiOAuthLogins();
  const home = new LocalAgentHomeStore(env.dataDir);
  const artifacts = new LocalArtifactStore(env.dataDir);
  const memory = new MarkdownMemoryStore(prisma);
  const stack = createConnectorStack(isComposioEnabled(env.composioApiKey), composioOverride);
  const connector = stack.destination;
  await connector.start();
  void stack.composio?.warmDirectory().catch(() => undefined);
  const runtime =
    env.agentRuntime === "scripted" ? new ScriptedAgentRuntime() : new PiAgentRuntime();
  const notifications = new ExpoPushProvider(env.dataDir);
  const httpsProduction = isHttpsProductionOrigin(env.webOrigin);
  const auth = createAuth(prisma, {
    secret: env.authSecret,
    baseURL: env.authUrl,
    webOrigin: env.webOrigin,
    signupsEnabled: env.signupsEnabled,
    signupAllowlist: env.signupAllowlist,
    extraOrigins: httpsProduction
      ? ["rakazo://"]
      : [
          "rakazo://",
          "exp://",
          "exp://*",
          "http://localhost:8081",
          "http://127.0.0.1:8081",
          "http://localhost:19006",
          "http://127.0.0.1:19006",
        ],
    beforeDeleteUser: async (userId) => {
      const bots = await prisma.bot.findMany({
        where: { userId },
        select: { id: true, workspaceId: true, name: true, archivedAt: true },
      });
      await Promise.all(
        bots.map((bot) =>
          destroyBot(
            { prisma, sandbox, home, jobs, artifacts, dataDir: env.dataDir },
            bot,
            {
              operationId: `account-delete:${userId}`,
              traceId: `account-delete:${userId}`,
              workspaceId: bot.workspaceId,
              userId,
              botId: bot.id,
              signal: new AbortController().signal,
            },
            { deleteMemories: true },
          ),
        ),
      );
      await rm(pushTokenPath(env.dataDir, userId), { force: true }).catch(() => undefined);
    },
  });
  const executor = createRunExecutor({
    prisma,
    runtime,
    sandbox,
    memory,
    home,
    artifacts,
    connector: stack.connector,
    listConnectedPluginSlugs: stack.composio?.listConnectedSlugs.bind(stack.composio),
    secrets: Array.from(
      new Set([
        ...collectDeploymentSecretValues(process.env),
        ...(env.openRouterKey ? [env.openRouterKey] : []),
        ...(env.composioApiKey ? [env.composioApiKey] : []),
      ]),
    ),
    secretStore: secrets,
    deploymentModelKey: env.openRouterKey,
    dataDir: env.dataDir,
    notifications,
    jobs,
    events,
  });

  const jobHandlers = createBackgroundJobHandlers({
    executor,
    prisma,
    sandbox,
    home,
    jobs,
    events,
    workerId: "api",
    runtime,
    deploymentModelKey: env.openRouterKey,
  });
  if (inMemoryJobs) {
    await inMemoryJobs.start(jobHandlers);
  }
  const reconciler = inMemoryJobs ? createJobReconciler({ prisma, jobs }) : undefined;
  reconciler?.start();

  const router = createRouter({
    prisma,
    events,
    auth,
    jobs,
    sandbox,
    memory,
    home,
    secrets,
    oauthLogins,
    composio: stack.composio,
    artifacts,
    dataDir: env.dataDir,
    env: {
      defaultProvider: env.defaultProvider,
      defaultModel: env.defaultModel,
      openRouterKey: env.openRouterKey,
      omnirouteBaseUrl: env.omnirouteBaseUrl,
      omnirouteApiKey: env.omnirouteApiKey,
      webOrigin: env.webOrigin,
      screenProxySecret: env.authSecret,
      sandboxProvider: env.sandboxProvider,
    },
  });
  const rpc = new RPCHandler(router);
  const app = new Hono();
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "SAMEORIGIN");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    c.header("Permissions-Policy", "camera=(), microphone=(self), geolocation=(), payment=()");
    c.header("Content-Security-Policy", HARDENED_CSP_HEADER);
    if (httpsProduction) {
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
    }
  });
  app.use(
    "*",
    cors({
      origin: (origin) => {
        if (!origin) return httpsProduction ? "" : env.webOrigin;
        return isTrustedOrigin(origin, env, httpsProduction) ? origin : "";
      },
      credentials: true,
    }),
  );
  app.use("*", async (c, next) => {
    if (!c.req.path.startsWith("/api/auth") && !c.req.path.startsWith("/rpc")) {
      return next();
    }
    const csrf = evaluateCsrfRequestSafety(
      c.req.raw,
      (origin) => isTrustedOrigin(origin, env, httpsProduction),
      httpsProduction,
    );
    if (!csrf.allowed) {
      const maskedIp = maskIpForAudit(extractSpoofProofClientIp(c.req.raw.headers));
      recordDiagnosticIncident({
        severity: "warn",
        layer: "security_perimeter",
        code: "CSRF_INTRUSION_BLOCKED",
        title: `Requête inter-origine (CSRF) bloquée depuis ${maskedIp}`,
        message: `Mutation ${c.req.method} ${c.req.path} rejetée (motif : ${csrf.reason}, origine : ${csrf.origin ?? "inconnue"}).`,
        dataDir: env.dataDir,
        context: {
          route: `${c.req.method} ${c.req.path}`,
          statusCode: 403,
          userAgent: c.req.header("user-agent")?.slice(0, 200),
        },
      });
      return c.json({ error: "Cross-origin request rejected by Rakazo security shield" }, 403);
    }
    return next();
  });
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    const path = new URL(c.req.url).pathname.replace("/api/auth", "");
    if (blockedAuthPaths.some((blocked) => path.startsWith(blocked))) {
      return c.json({ error: "Not available in version 1" }, 404);
    }

    if (!isSensitiveAuthMutation(c.req.method, path)) {
      return auth.handler(c.req.raw);
    }

    const clientIp = extractSpoofProofClientIp(c.req.raw.headers);
    const preVerdict = globalAuthIntrusionShield.evaluatePreAuth(clientIp);
    if (!preVerdict.allowed) {
      c.header("Retry-After", String(preVerdict.retryAfterSec));
      return c.json(
        {
          error:
            "Trop de tentatives d'authentification échouées depuis cette adresse IP. Votre compte reste intact sur vos autres appareils.",
          retryAfterSec: preVerdict.retryAfterSec,
        },
        429,
      );
    }

    const response = await auth.handler(c.req.raw);
    const succeeded = response.status < 400;
    const postVerdict = globalAuthIntrusionShield.recordAuthOutcome(clientIp, succeeded);

    if (!succeeded) {
      if (postVerdict.newlyBanned) {
        const maskedIp = maskIpForAudit(clientIp);
        recordDiagnosticIncident({
          severity: "warn",
          layer: "security_perimeter",
          code: "AUTH_BRUTEFORCE_IP_BANNED",
          title: `Tentative de bruteforce neutralisée (${maskedIp})`,
          message: `L'adresse IP ${maskedIp} a été bannie temporairement pendant ${Math.round(postVerdict.retryAfterSec / 60)} min (palier #${postVerdict.strikeCount}) après échecs répétés sur /api/auth${path}.`,
          dataDir: env.dataDir,
          context: {
            route: `${c.req.method} /api/auth${path}`,
            statusCode: 429,
            userAgent: c.req.header("user-agent")?.slice(0, 200),
          },
        });
      }
      if (httpsProduction) {
        await new Promise((resolve) => setTimeout(resolve, 180 + Math.floor(Math.random() * 80)));
      }
    }

    return response;
  });
  app.onError((err, c) => {
    recordDiagnosticIncident({
      severity: "error",
      layer: "api_rpc",
      code: "UNHANDLED_HTTP_ERROR",
      title: `Exception HTTP sur ${c.req.method} ${c.req.path}`,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      dataDir: env.dataDir,
      context: {
        route: `${c.req.method} ${c.req.path}`,
        statusCode: 500,
      },
    });
    return c.json({ error: "Internal Server Error" }, 500);
  });
  app.use("/rpc/*", async (c, next) => {
    const session = await auth.api.getSession({ headers: sessionHeaders(c.req.raw) });
    const actor = session?.user
      ? await requireMembership(prisma, session.user.id).catch(() => null)
      : null;
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: "/rpc",
      context: { actor, signal: c.req.raw.signal },
    });
    if (matched) {
      if (response.status >= 500) {
        recordDiagnosticIncident({
          severity: "error",
          layer: "api_rpc",
          code: "ORPC_INTERNAL_ERROR",
          title: `Erreur interne oRPC (${response.status}) sur ${c.req.path}`,
          message: `Procédure ${c.req.path} a retourné HTTP ${response.status}.`,
          dataDir: env.dataDir,
          context: {
            route: c.req.path,
            statusCode: response.status,
          },
        });
      }
      return c.newResponse(response.body, response);
    }
    await next();
  });
  mountVoiceHttpRoutes(app, { prisma, secrets }, async (c) => {
    const session = await auth.api.getSession({ headers: sessionHeaders(c.req.raw) });
    if (!session?.user) return null;
    return requireMembership(prisma, session.user.id).catch(() => null);
  });

  const webhookRateWindow = new Map<string, number[]>();
  app.post("/api/webhooks/trigger/:botId", async (c) => {
    const botId = c.req.param("botId");
    const rawBody = await c.req.text();
    if (Buffer.byteLength(rawBody, "utf8") > WEBHOOK_MAX_BODY_BYTES) {
      return c.json({ error: "Payload webhook trop volumineux (max 32 Ko)." }, 413);
    }

    const bot = await prisma.bot.findFirst({
      where: { id: botId, archivedAt: null },
      include: { thread: true },
    });
    if (!bot || !bot.thread) {
      return c.json({ error: "Agent cible introuvable." }, 404);
    }

    const whConfig = extractBotInboundWebhookMetadata(
      (bot.metadata as Record<string, unknown> | null | undefined) ?? undefined,
    );
    if (!whConfig.enabled || !whConfig.secretId) {
      return c.json({ error: "Webhook entrant désactivé pour cet agent." }, 403);
    }

    const nowMs = Date.now();
    const recentHits = (webhookRateWindow.get(bot.id) ?? []).filter((ts) => nowMs - ts < 60_000);
    if (recentHits.length >= whConfig.rateLimitPerMinute) {
      return c.json({ error: "Plafond de requêtes webhook par minute atteint." }, 429);
    }
    recentHits.push(nowMs);
    webhookRateWindow.set(bot.id, recentHits);

    const secretRow = await prisma.secret.findUnique({ where: { id: whConfig.secretId } });
    if (!secretRow) {
      return c.json({ error: "Secret webhook introuvable." }, 403);
    }
    const rawSecret = secrets.load(secretRow.ciphertext);
    const sigCheck = verifyInboundWebhookSignature({
      secret: rawSecret,
      signatureHeader: c.req.header("x-rakazo-signature"),
      rawBody,
      nowMs,
    });
    if (!sigCheck.valid) {
      recordDiagnosticIncident({
        severity: "warn",
        layer: "security_perimeter",
        code: "WEBHOOK_SIGNATURE_REJECTED",
        title: `Signature webhook rejetée sur l'agent ${bot.name}`,
        message: `Motif : ${sigCheck.reason}`,
        dataDir: env.dataDir,
        context: { route: `POST /api/webhooks/trigger/${bot.id}`, statusCode: 403, botId: bot.id },
      });
      return c.json({ error: `Signature HMAC invalide (${sigCheck.reason}).` }, 403);
    }

    let parsedBodyJson: unknown;
    try {
      parsedBodyJson = JSON.parse(rawBody);
    } catch {
      return c.json({ error: "Corps JSON webhook invalide." }, 400);
    }
    const parsedPayload = InboundWebhookPayloadSchema.safeParse(parsedBodyJson);
    if (!parsedPayload.success) {
      return c.json({ error: "Schéma JSON webhook invalide." }, 400);
    }

    if (
      whConfig.allowedSources.length > 0 &&
      !whConfig.allowedSources.includes(parsedPayload.data.source)
    ) {
      return c.json({ error: `Source '${parsedPayload.data.source}' non autorisée.` }, 403);
    }

    const promptText = buildInboundWebhookPrompt(parsedPayload.data);
    const sent = await events.sendUserMessage({
      workspaceId: bot.workspaceId,
      threadId: bot.thread.id,
      botId: bot.id,
      userId: bot.thread.userId,
      blocks: [{ kind: "text", text: promptText }],
      prompt: promptText,
      trigger: "user",
    });
    if (sent.runId) {
      await jobs.enqueue(runContinueJob(sent.runId));
    }
    return c.json({ ok: true, runId: sent.runId, seq: sent.seq });
  });
  app.get("/health", (c) => {
    if (httpsProduction) {
      return c.json({ ok: true });
    }
    return c.json({
      ok: true,
      runtime: env.agentRuntime,
      sandbox: env.sandboxProvider,
      composio: Boolean(stack.composio),
      jobs: jobKind,
      realtime: realtime.describe().id,
      revision: env.gitSha ?? null,
    });
  });

  return {
    app,
    prisma,
    jobs,
    sandbox,
    connector,
    composio: stack.composio,
    executor,
    stop: async () => {
      oauthLogins.abortAll();
      await reconciler?.stop();
      await jobs.close();
      await realtime.close();
      await connector.stop();
      await prisma.$disconnect().catch(() => undefined);
      await created.pool?.end().catch(() => undefined);
    },
  };
}

function isTrustedOrigin(origin: string, env: AppEnv, httpsProduction = false) {
  if (!origin) return true;
  if (origin === env.webOrigin || origin === env.apiUrl || origin === env.authUrl) return true;
  if (origin.startsWith("rakazo://")) return true;
  if (httpsProduction) {
    return false;
  }
  if (origin.startsWith("exp://")) return true;
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

function sessionHeaders(request: Request) {
  const headers = new Headers(request.headers);
  const authz = headers.get("authorization");
  if (authz?.toLowerCase().startsWith("bearer ") && !headers.get("cookie")) {
    headers.set("cookie", `better-auth.session_token=${authz.slice(7).trim()}`);
  }
  return headers;
}
