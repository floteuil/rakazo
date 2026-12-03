import { randomBytes, randomUUID } from "node:crypto";
import { implement, ORPCError } from "@orpc/server";
import {
  type AdapterContext,
  type AgentHomeStore,
  type ArtifactStore,
  computerControlExpireJobKey,
  type JobPublisher,
  type MemoryStore,
  routineJobKey,
  routineWakeupJob,
  runContinueJob,
  runJobKey,
  type SandboxProvider,
} from "@rakazo/adapter-kit";
import {
  acquireComputerExecutionLease,
  applyTeachingDesktopInput,
  archiveBot,
  type ComposioProvider,
  ComputerBusyError,
  type ComputerExecutionLease,
  checkpointAndRecordComputerWorkspace,
  clearRecordedIncidents,
  createPromptCompilerService,
  createVoiceProvider,
  deleteSupermemoryContainer,
  destroyBot,
  discoverWorkspaceWorkflowRecipes,
  displayBotWorkspacePath,
  type EncryptedSecretStore,
  executePromptArena,
  expireComputerControl,
  getConnectorReadinessMap,
  hasActiveComputerControl,
  inspectOpenRouterModel,
  invokeAcpExternalAgent,
  isSupermemoryEnabled,
  listPiCatalog,
  type PiOAuthLogins,
  probeOmniRouteHealth,
  provisionComputer,
  readBotMemoryDecisions,
  recordDiagnosticIncident,
  releaseComputerExecutionLease,
  resolveBotWorkspacePath,
  runDeepSelfDiagnostics,
  sanitizeComposioError,
  savePushToken,
  scheduleComputerControlExpiry,
  scheduleComputerSleep,
  screenLeaseIdForRun,
  scriptedCatalogEntry,
  serializeModelSecret,
  supermemoryContainerTag,
  takeoverLeaseMs,
  toComputerRef,
  touchRunningComputer,
} from "@rakazo/adapters";
import type { Auth } from "@rakazo/auth";
import {
  type Actor,
  analyzeSentinelTelemetry,
  appContract,
  buildRakazoA2AAgentCard,
  type BotInferenceConfig,
  type ComputerStatus,
  DEFAULT_PROMPT_COMPILER_MODEL,
  extractBotInboundWebhookMetadata,
  extractBotPermissionRules,
  findDuplicateActiveRun,
  isBannedAutoApproveTarget,
  type Me,
  type MessageBlock,
  type PermissionRule,
  SOVEREIGN_WORKFLOW_RECIPES,
  type TelemetryLogEntry,
  type ThreadSnapshot,
} from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  AttachmentValidationError,
  computerScreenSize,
  nextCronDate,
  projectMessages,
} from "@rakazo/core";
import {
  createRepos,
  findDefaultModelCredential,
  findDefaultVoiceCredential,
  IsolationError,
  newestModelCredentialOrder,
  newestVoiceCredentialOrder,
  Prisma,
  type PrismaClient,
  parseComputerMode,
  recordPromptExecutionLogAsync,
  type ThreadEvents,
} from "@rakazo/db";
import {
  buildSendPrompt,
  buildUserMessageBlocks,
  createOwnedArtifact,
  getOwnedArtifact,
  resolveSendAttachments,
} from "./artifacts.js";
import { addScreenProxyCapability } from "./screen-proxy.js";
import { queryWorkspaceSearch } from "./search.js";
import { withSerializableRetry } from "./serializable-retry.js";
import { createSkillsService } from "./skills.js";
import { assertTeachingSendAllowed, createTaughtSkillsService } from "./taught-skills.js";
import { loadAllMessages, loadMessagePage } from "./thread-message-pages.js";
import {
  listVoiceCatalog,
  loadDefaultVoiceCredential,
  loadVoiceCredential,
  persistVoiceCredential,
  prepareVoice,
  toVoiceCredential,
  toVoiceStatus,
  voiceContext,
} from "./voice.js";

const MAX_COMPUTER_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const THREAD_MESSAGE_PAGE_SIZE = 100;
const EXPORT_MESSAGE_PAGE_SIZE = 500;

function computerContext(actor: Actor, botId: string, operationId: string): AdapterContext {
  return {
    operationId,
    traceId: operationId,
    workspaceId: actor.workspaceId,
    userId: actor.userId,
    botId,
    signal: new AbortController().signal,
  };
}

export interface RouterDeps {
  prisma: PrismaClient;
  events: ThreadEvents;
  auth: Auth;
  jobs: JobPublisher;
  sandbox: SandboxProvider;
  memory: MemoryStore;
  home: AgentHomeStore;
  secrets: EncryptedSecretStore;
  oauthLogins: PiOAuthLogins;
  composio?: ComposioProvider;
  artifacts: ArtifactStore;
  dataDir: string;
  env: {
    defaultProvider: string;
    defaultModel: string;
    openRouterKey?: string;
    omnirouteBaseUrl?: string;
    omnirouteApiKey?: string;
    webOrigin: string;
    screenProxySecret: string;
    sandboxProvider: string;
  };
}

export function createRouter(deps: RouterDeps) {
  const os = implement(appContract).$context<{ actor: Actor | null; signal?: AbortSignal }>();
  const repos = createRepos(deps.prisma);
  const taughtSkills = createTaughtSkillsService({
    prisma: deps.prisma,
    events: deps.events,
    jobs: deps.jobs,
    sandbox: deps.sandbox,
    home: deps.home,
    dataDir: deps.dataDir,
  });
  const skills = createSkillsService({
    prisma: deps.prisma,
    advisorOptions: {
      omnirouteBaseUrl: deps.env.omnirouteBaseUrl ?? process.env.OMNIROUTE_BASE_URL,
      omnirouteApiKey: deps.env.omnirouteApiKey ?? process.env.OMNIROUTE_API_KEY,
      openRouterApiKey: deps.env.openRouterKey ?? process.env.OPENROUTER_API_KEY,
    },
  });

  const authed = os.use(async ({ context, next }) => {
    if (!context.actor) throw new ORPCError("UNAUTHORIZED");
    return next({ context: { ...context, actor: context.actor } });
  });

  return os.router({
    health: os.health.handler(async () => ({ ok: true as const, version: "0.1.0" })),
    me: authed.me.handler(async ({ context }): Promise<Me> => meDto(deps, context.actor)),
    bootstrap: authed.bootstrap.handler(async ({ context, input }) => {
      const actor = context.actor;
      const [me, bots, archivedBots] = await Promise.all([
        meDto(deps, actor),
        repos.listBots(actor),
        repos.listBots(actor, { archived: true }),
      ]);
      const active = bots.find((bot) => bot.id === input.botId) ?? bots[0];
      const [thread, routines] = active
        ? await Promise.all([
            snapshot(deps, actor, active.id),
            listRoutinesDto(deps, actor, active.id),
          ])
        : [null, []];
      return { me, bots, archivedBots, thread, routines };
    }),
    deployment: {
      get: authed.deployment.get.handler(async ({ context }) => {
        if (!context.actor.isDeploymentOwner) throw new ORPCError("FORBIDDEN");
        return deploymentDto(deps.prisma, deps.env.sandboxProvider);
      }),
      update: authed.deployment.update.handler(async ({ context, input }) => {
        if (!context.actor.isDeploymentOwner) throw new ORPCError("FORBIDDEN");
        if (
          input.signupsEnabled === true &&
          (process.env.SIGNUPS_ENABLED === "false" || process.env.SIGNUPS_ENABLED === "0")
        ) {
          throw new ORPCError("FORBIDDEN", {
            message:
              "Les inscriptions sont verrouillées au niveau serveur (SIGNUPS_ENABLED=false).",
          });
        }
        if (input.computerHost === "this-mac" && deps.env.sandboxProvider !== "docker") {
          throw new ORPCError("BAD_REQUEST", {
            message:
              "This Mac mode is only available when SANDBOX_PROVIDER=docker on a personal local app.",
          });
        }
        await deps.prisma.deploymentSettings.upsert({
          where: { id: "default" },
          create: {
            id: "default",
            ownerUserId: context.actor.userId,
            signupsEnabled: input.signupsEnabled ?? true,
            signupAllowlist: (input.signupAllowlist ?? []).join(","),
            computerHost: input.computerHost ?? undefined,
          },
          update: {
            ...(input.signupsEnabled === undefined ? {} : { signupsEnabled: input.signupsEnabled }),
            ...(input.signupAllowlist ? { signupAllowlist: input.signupAllowlist.join(",") } : {}),
            ...(input.computerHost === undefined ? {} : { computerHost: input.computerHost }),
          },
        });
        return deploymentDto(deps.prisma, deps.env.sandboxProvider);
      }),
    },
    models: {
      list: authed.models.list.handler(async () => [...listPiCatalog(), scriptedCatalogEntry]),
      credentials: authed.models.credentials.handler(async ({ context }) => {
        const rows = await deps.prisma.userModelCredential.findMany({
          where: { userId: context.actor.userId, workspaceId: context.actor.workspaceId },
          orderBy: newestModelCredentialOrder,
        });
        return rows.map((row) => ({
          id: row.id,
          provider: row.provider,
          label: row.label,
          hasKey: true,
          isDefault: row.isDefault,
        }));
      }),
      connect: authed.models.connect.handler(async ({ context, input }) => {
        return persistModelCredential(deps, context.actor, {
          provider: input.provider,
          plaintext: input.apiKey,
          label: input.label,
          modelId: input.modelId,
          signal: context.signal,
        });
      }),
      beginOAuth: authed.models.beginOAuth.handler(async ({ context, input }) => {
        return deps.oauthLogins.begin({
          userId: context.actor.userId,
          workspaceId: context.actor.workspaceId,
          provider: input.provider,
          modelId: input.modelId,
          label: input.label,
          signal: context.signal,
        });
      }),
      completeOAuth: authed.models.completeOAuth.handler(async ({ context, input }) => {
        const result = await deps.oauthLogins.complete(input.loginId, {
          userId: context.actor.userId,
          workspaceId: context.actor.workspaceId,
        });
        return result.status === "connected" ? { status: "ready" as const } : result;
      }),
      finishOAuth: authed.models.finishOAuth.handler(async ({ context, input }) => {
        throwIfAborted(context.signal);
        const result = await deps.oauthLogins.finish(
          input.loginId,
          context.actor,
          async (login) => {
            return persistModelCredential(deps, context.actor, {
              provider: login.provider,
              plaintext: serializeModelSecret({ kind: "oauth", credential: login.credential }),
              label: login.label ?? "ChatGPT Plus/Pro",
              modelId: login.modelId,
              signal: login.signal,
            });
          },
        );
        if (result.status === "pending") {
          throw new ORPCError("CONFLICT", { message: "Sign-in has not finished yet." });
        }
        if (result.status === "error") {
          throw new ORPCError("NOT_FOUND", { message: result.error });
        }
        return result.value;
      }),
      cancelOAuth: authed.models.cancelOAuth.handler(async ({ context, input }) => {
        await deps.oauthLogins.cancel(input.loginId, context.actor);
        return { ok: true as const };
      }),
      setDefault: authed.models.setDefault.handler(async ({ context, input }) => {
        await withSerializableRetry(() =>
          deps.prisma.$transaction(
            async (tx) => {
              const credential = await tx.userModelCredential.findFirst({
                where: {
                  userId: context.actor.userId,
                  workspaceId: context.actor.workspaceId,
                  provider: input.provider,
                },
                orderBy: newestModelCredentialOrder,
              });
              if (!credential) {
                throw new ORPCError("NOT_FOUND", {
                  message: `No model credential is connected for ${input.provider} in this workspace.`,
                });
              }
              await tx.userModelCredential.updateMany({
                where: {
                  userId: context.actor.userId,
                  workspaceId: context.actor.workspaceId,
                },
                data: { isDefault: false },
              });
              await tx.userModelCredential.update({
                where: { id: credential.id },
                data: { defaultModel: input.modelId, isDefault: true },
              });
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          ),
        );
        return { ok: true as const };
      }),
      inspectOpenRouter: authed.models.inspectOpenRouter.handler(async ({ input }) => {
        return inspectOpenRouterModel(input.slug);
      }),
    },
    bots: {
      list: authed.bots.list.handler(async ({ context }) => repos.listBots(context.actor)),
      listArchived: authed.bots.listArchived.handler(async ({ context }) =>
        repos.listBots(context.actor, { archived: true }),
      ),
      get: authed.bots.get.handler(async ({ context, input }) => {
        const found = (await repos.listBots(context.actor)).find((bot) => bot.id === input.botId);
        if (!found) throw new IsolationError();
        return found;
      }),
      create: authed.bots.create.handler(async ({ context, input }) =>
        repos.createBot(context.actor, input),
      ),
      duplicate: authed.bots.duplicate.handler(async ({ context, input }) => {
        const source = await repos.getBot(context.actor, input.botId);
        const sourceMetadata = (source.metadata as Record<string, unknown>) ?? {};
        const sourceInference =
          (source as { inference?: BotInferenceConfig }).inference ??
          (sourceMetadata.inference as BotInferenceConfig | undefined);
        return repos.createBot(context.actor, {
          name: duplicateBotName(source.name),
          title: source.title,
          description: source.description,
          instructions: source.instructions,
          notifyOnFinish: source.notifyOnFinish,
          color: source.color,
          computerMode: source.computer?.scope === "dedicated" ? "dedicated" : "team",
          metadata: sourceMetadata,
          inference: sourceInference,
        });
      }),
      update: authed.bots.update.handler(async ({ context, input }) => {
        return repos.updateBot(context.actor, input);
      }),
      setComputer: authed.bots.setComputer.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer) throw new IsolationError();
        const currentMode = bot.computer.scope === "dedicated" ? "dedicated" : "team";
        if (currentMode === input.mode) {
          return repos.setBotComputer(context.actor, bot.id, input.mode);
        }
        const claimed = await deps.prisma.bot.updateMany({
          where: { id: bot.id, computerSwitching: false },
          data: { computerSwitching: true },
        });
        if (claimed.count !== 1) throw new ORPCError("CONFLICT");
        try {
          const active = await deps.prisma.run.findFirst({
            where: { botId: bot.id, status: { in: [...ACTIVE_RUN_STATUSES] } },
            select: { id: true },
          });
          if (active) {
            throw new ORPCError("BAD_REQUEST", { message: "Stop the bot first" });
          }
          if (bot.computer.controlBotId === bot.id && hasActiveComputerControl(bot.computer)) {
            throw new ORPCError("BAD_REQUEST", { message: "Release the computer first" });
          }
          if (bot.computer.scope === "dedicated" && bot.computer.providerRef) {
            const ctx = computerContext(context.actor, bot.id, "computer.switch");
            const ref = toComputerRef(bot.computer);
            if (bot.computer.state === "running") {
              await checkpointAndRecordComputerWorkspace(deps, bot.computer, ref, ctx);
              await deps.sandbox.stop(ref, ctx);
            }
            await deps.prisma.computerExecutionLease.deleteMany({
              where: { computerId: bot.computer.id, botId: bot.id },
            });
            await deps.prisma.computer.update({
              where: { id: bot.computer.id },
              data: {
                state: "stopped",
                controlHolder: "none",
                controlLeaseId: null,
                controlLeaseExpiresAt: null,
                controlBotId: null,
                executionRunId: null,
                executionBotId: null,
                executionLeaseExpiresAt: null,
              },
            });
          }
          return await repos.setBotComputer(context.actor, bot.id, input.mode);
        } finally {
          await deps.prisma.bot.updateMany({
            where: { id: bot.id },
            data: { computerSwitching: false },
          });
        }
      }),
      archive: authed.bots.archive.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId, { includeArchived: true });
        await archiveBot(
          {
            prisma: deps.prisma,
            sandbox: deps.sandbox,
            home: deps.home,
            jobs: deps.jobs,
            dataDir: deps.dataDir,
          },
          bot,
          computerContext(context.actor, bot.id, "archive"),
        );
        return { ok: true as const };
      }),
      restore: authed.bots.restore.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId, { includeArchived: true });
        if (!bot.archivedAt) return { ok: true as const };
        await deps.prisma.bot.update({ where: { id: bot.id }, data: { archivedAt: null } });
        return { ok: true as const };
      }),
      remove: authed.bots.remove.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId, { includeArchived: true });
        await destroyBot(
          {
            prisma: deps.prisma,
            sandbox: deps.sandbox,
            home: deps.home,
            jobs: deps.jobs,
            artifacts: deps.artifacts,
            dataDir: deps.dataDir,
          },
          bot,
          {
            operationId: "destroy",
            traceId: "destroy",
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
            signal: new AbortController().signal,
          },
          { deleteMemories: input.deleteMemories },
        );
        return { ok: true as const };
      }),
      memoryDecisions: authed.bots.memoryDecisions.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const entries = await readBotMemoryDecisions(deps.memory, bot.id, {
          operationId: "memory-decisions",
          traceId: bot.id,
          workspaceId: context.actor.workspaceId,
          userId: context.actor.userId,
          botId: bot.id,
          signal: new AbortController().signal,
        });
        const limit = input.limit ?? 50;
        return { entries: entries.slice(-limit).reverse() };
      }),
      addPermissionRule: authed.bots.addPermissionRule.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (
          input.effect === "allow" &&
          isBannedAutoApproveTarget(
            input.toolPattern,
            input.argPattern ? { command: input.argPattern, path: input.argPattern } : undefined,
          )
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: `Par sécurité (ExecPolicy), '${input.toolPattern}' ne peut pas faire l'objet d'une règle d'auto-approbation permanente.`,
          });
        }
        const currentMeta =
          bot.metadata && typeof bot.metadata === "object" && !Array.isArray(bot.metadata)
            ? (bot.metadata as Record<string, unknown>)
            : {};
        const existingRules = extractBotPermissionRules(currentMeta);
        const newRule: PermissionRule = {
          id: `pr_${randomUUID().slice(0, 8)}`,
          toolPattern: input.toolPattern.trim(),
          ...(input.argPattern?.trim() ? { argPattern: input.argPattern.trim() } : {}),
          effect: input.effect,
          scope: input.scope,
          ...(input.scope === "thread" && bot.thread
            ? { threadId: input.threadId ?? bot.thread.id }
            : {}),
          createdAt: new Date().toISOString(),
          ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
        };
        const updatedRules = [
          ...existingRules.filter(
            (r) =>
              !(
                r.toolPattern.toLowerCase() === newRule.toolPattern.toLowerCase() &&
                (r.argPattern ?? "").toLowerCase() === (newRule.argPattern ?? "").toLowerCase() &&
                r.scope === newRule.scope
              ),
          ),
          newRule,
        ].slice(-50);
        await repos.updateBot(context.actor, {
          botId: bot.id,
          metadata: { ...currentMeta, permissionRules: updatedRules },
        });
        return { rule: newRule, rules: updatedRules };
      }),
      removePermissionRule: authed.bots.removePermissionRule.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const currentMeta =
          bot.metadata && typeof bot.metadata === "object" && !Array.isArray(bot.metadata)
            ? (bot.metadata as Record<string, unknown>)
            : {};
        const updatedRules = extractBotPermissionRules(currentMeta).filter(
          (rule) => rule.id !== input.ruleId,
        );
        await repos.updateBot(context.actor, {
          botId: bot.id,
          metadata: { ...currentMeta, permissionRules: updatedRules },
        });
        return { rules: updatedRules };
      }),
      listRecipes: authed.bots.listRecipes.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer || bot.computer.state !== "running" || !bot.computer.providerRef) {
          return { recipes: [...SOVEREIGN_WORKFLOW_RECIPES] };
        }
        const computerMode = parseComputerMode(bot.computer.scope);
        const computerRef = toComputerRef(bot.computer);
        const ctx = computerContext(context.actor, bot.id, "list-recipes");
        const recipes = await discoverWorkspaceWorkflowRecipes({
          listFiles: async (relPath) => {
            const entries = await deps.sandbox.listFiles(
              computerRef,
              resolveBotWorkspacePath(computerMode, bot.id, relPath),
              ctx,
            );
            return entries.map((entry) => ({
              ...entry,
              path: displayBotWorkspacePath(computerMode, bot.id, relPath, entry.path),
            }));
          },
          readFile: async (relPath) => {
            try {
              const bytes = await deps.sandbox.readFile(
                computerRef,
                resolveBotWorkspacePath(computerMode, bot.id, relPath),
                ctx,
                { maxBytes: 24_000 },
              );
              return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            } catch {
              return null;
            }
          },
        }).catch(() => [...SOVEREIGN_WORKFLOW_RECIPES]);
        return { recipes };
      }),
      getWebhookStatus: authed.bots.getWebhookStatus.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const currentMeta =
          bot.metadata && typeof bot.metadata === "object" && !Array.isArray(bot.metadata)
            ? (bot.metadata as Record<string, unknown>)
            : {};
        return {
          config: extractBotInboundWebhookMetadata(currentMeta),
          triggerPath: `/api/webhooks/trigger/${bot.id}`,
        };
      }),
      configureWebhook: authed.bots.configureWebhook.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const currentMeta =
          bot.metadata && typeof bot.metadata === "object" && !Array.isArray(bot.metadata)
            ? (bot.metadata as Record<string, unknown>)
            : {};
        const existing = extractBotInboundWebhookMetadata(currentMeta);

        let secretId = existing.secretId;
        let secretPrefix = existing.secretPrefix;
        let newSecret: string | undefined;

        if (input.rotateSecret || (input.enabled && !secretId)) {
          const generated = `rk_whk_${randomBytes(24).toString("hex")}`;
          const stored = await deps.secrets.put(generated, {
            operationId: "webhook-secret",
            traceId: bot.id,
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
            signal: new AbortController().signal,
          });
          await deps.prisma.secret.create({
            data: {
              id: stored.id,
              userId: context.actor.userId,
              workspaceId: context.actor.workspaceId,
              kind: "webhook",
              ciphertext: stored.ciphertext,
            },
          });
          secretId = stored.id;
          secretPrefix = `${generated.slice(0, 12)}…`;
          newSecret = generated;
        }

        const nextConfig = {
          enabled: input.enabled,
          ...(secretId ? { secretId } : {}),
          ...(secretPrefix ? { secretPrefix } : {}),
          defaultMode: input.defaultMode ?? existing.defaultMode,
          allowedSources: input.allowedSources ?? existing.allowedSources,
          rateLimitPerMinute: existing.rateLimitPerMinute,
          updatedAt: new Date().toISOString(),
        };

        await repos.updateBot(context.actor, {
          botId: bot.id,
          metadata: { ...currentMeta, inboundWebhook: nextConfig },
        });

        return {
          config: nextConfig,
          triggerPath: `/api/webhooks/trigger/${bot.id}`,
          ...(newSecret ? { newSecret } : {}),
        };
      }),
    },
    threads: {
      get: authed.threads.get.handler(async ({ context, input }) =>
        snapshot(deps, context.actor, input.botId),
      ),
      messages: authed.threads.messages.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread) throw new IsolationError();
        return loadMessagePage(
          deps.prisma,
          bot.thread.id,
          input.before,
          THREAD_MESSAGE_PAGE_SIZE,
          input.around,
        );
      }),
      subscribe: authed.threads.subscribe.handler(async function* ({ context, input }) {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread) throw new IsolationError();
        for await (const event of deps.events.follow(bot.thread.id, input.cursor, context.signal)) {
          yield event;
        }
      }),
      send: authed.threads.send.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread) throw new IsolationError();
        await assertTeachingSendAllowed(deps.prisma, context.actor.workspaceId, bot.id);
        if (input.clientNonce) {
          const dup = await deps.prisma.run.findFirst({
            where: { workspaceId: context.actor.workspaceId, clientNonce: input.clientNonce },
          });
          if (dup) return { taskId: dup.taskId, runId: dup.id, seq: 0 };
        }
        // Déduplication Sémantique same-request (Token Saver)
        const activeRuns = await deps.prisma.run.findMany({
          where: {
            botId: bot.id,
            status: { in: ["queued", "running"] },
          },
          select: { id: true, taskId: true, status: true, task: { select: { prompt: true } } },
        });
        const activeRunsMapped = activeRuns.map((r) => ({
          id: r.id,
          taskId: r.taskId,
          status: r.status,
          prompt: r.task.prompt,
        }));
        const duplicateRun = input.text
          ? findDuplicateActiveRun(activeRunsMapped, input.text)
          : null;
        if (duplicateRun) {
          return { taskId: duplicateRun.taskId, runId: duplicateRun.id, seq: 0 };
        }
        const { blocks: attachmentBlocks, artifacts } = await resolveSendAttachments(
          deps,
          context.actor,
          bot.id,
          input.artifactIds,
        );
        const blocks = buildUserMessageBlocks(input.text, attachmentBlocks);
        const prompt = buildSendPrompt(input.text, artifacts);
        // One transaction for message, run, and event: serialized against clearThread by the
        // thread-row lock, so a concurrent clear either sees the committed run and cancels it
        // or strictly precedes the whole send.
        const sent = await deps.events.sendUserMessage({
          workspaceId: context.actor.workspaceId,
          threadId: bot.thread.id,
          botId: bot.id,
          userId: context.actor.userId,
          blocks,
          prompt,
          trigger: "user",
          clientNonce: input.clientNonce,
          linkMessageToRun: true,
        });
        const runId = sent.runId!;
        await deps.prisma.run.updateMany({
          where: {
            botId: bot.id,
            status: "queued",
            id: { not: runId },
          },
          data: { status: "cancelled", completedAt: new Date() },
        });
        await deps.jobs.enqueue(runContinueJob(runId));
        return { taskId: sent.taskId!, runId, seq: sent.seq };
      }),
      stop: authed.threads.stop.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const activeRuns = await deps.prisma.run.findMany({
          where: {
            botId: bot.id,
            status: { in: [...ACTIVE_RUN_STATUSES] },
          },
          select: { id: true },
        });
        await deps.prisma.run.updateMany({
          where: {
            botId: bot.id,
            status: { in: [...ACTIVE_RUN_STATUSES] },
          },
          data: { status: "cancelled", completedAt: new Date() },
        });
        await Promise.allSettled(activeRuns.map((run) => deps.jobs.cancel(runJobKey(run.id))));
        await deps.prisma.computerExecutionLease.deleteMany({ where: { botId: bot.id } });
        await deps.prisma.computer.updateMany({
          where: { executionBotId: bot.id },
          data: {
            executionRunId: null,
            executionBotId: null,
            executionLeaseExpiresAt: null,
          },
        });
        if (bot.computer?.providerRef) {
          await deps.sandbox
            .releaseScreen?.(
              toComputerRef(bot.computer),
              computerContext(context.actor, bot.id, "stop"),
            )
            .catch(() => undefined);
        }
        await deps.prisma.event.deleteMany({
          where: {
            type: "thread.progress",
            runId: { in: activeRuns.map((run) => run.id) },
          },
        });
        return { ok: true as const };
      }),
      clear: authed.threads.clear.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread) throw new IsolationError();
        const { cancelledRunIds } = await deps.events.clearThread({
          workspaceId: context.actor.workspaceId,
          threadId: bot.thread.id,
          botId: bot.id,
        });
        await Promise.all(
          cancelledRunIds.map((runId) => deps.jobs.cancel(runJobKey(runId)).catch(() => undefined)),
        );
        if (isSupermemoryEnabled(process.env.SUPERMEMORY_API_KEY)) {
          // Best effort: the conversation rows are already deleted, so failing the clear here
          // would help nothing — a failed purge only leaves stale summaries recallable.
          const purged = await deleteSupermemoryContainer(supermemoryContainerTag(bot.id));
          if (!purged.ok) {
            console.error("supermemory purge after thread clear failed", purged.error);
          }
        }
        return { ok: true as const };
      }),
      rollbackFile: authed.threads.rollbackFile.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread || !bot.computer) throw new IsolationError();

        const normalizedSnap = input.snapshotPath.replace(/\\/g, "/").replace(/^\/+/, "");
        if (!normalizedSnap.startsWith(".rakazo/snapshots/") || normalizedSnap.includes("..")) {
          throw new ORPCError("BAD_REQUEST", { message: "Chemin de snapshot invalide." });
        }
        if (input.path.includes("..")) {
          throw new ORPCError("BAD_REQUEST", { message: "Chemin cible invalide." });
        }

        const message = await deps.prisma.message.findFirst({
          where: { id: input.messageId, threadId: bot.thread.id },
        });
        if (!message) {
          throw new ORPCError("NOT_FOUND", { message: "Message de modification introuvable." });
        }

        const currentBlocks = Array.isArray(message.blocks)
          ? (message.blocks as MessageBlock[])
          : [];
        const diffBlock = currentBlocks.find(
          (b): b is Extract<MessageBlock, { kind: "file_diff" }> =>
            b.kind === "file_diff" &&
            b.snapshotPath === input.snapshotPath &&
            b.path === input.path,
        );
        if (!diffBlock) {
          throw new ORPCError("NOT_FOUND", {
            message: "Bloc file_diff correspondant introuvable.",
          });
        }
        if (diffBlock.rolledBack) {
          return { ok: true as const, restored: false, deletedCreated: false };
        }

        const computerMode = parseComputerMode(bot.computer.scope);
        const ctx = computerContext(context.actor, bot.id, "rollback");
        const computerRef =
          bot.computer.state === "running" && bot.computer.providerRef
            ? toComputerRef(bot.computer)
            : await provisionComputer(deps, bot.computer.id, ctx);
        scheduleComputerSleep(deps.jobs, bot.computer.id);

        const storedSnapshotPath = resolveBotWorkspacePath(computerMode, bot.id, normalizedSnap);
        const rawSnapshotBytes = await deps.sandbox
          .readFile(computerRef, storedSnapshotPath, ctx, { maxBytes: 512_000 })
          .catch(() => null);
        if (!rawSnapshotBytes) {
          throw new ORPCError("NOT_FOUND", {
            message: "Snapshot pré-édition introuvable sur le bac à sable.",
          });
        }

        const snapshotJson = JSON.parse(new TextDecoder("utf-8").decode(rawSnapshotBytes)) as {
          path?: string;
          createdNew?: boolean;
          content?: string | null;
        };
        const targetStoredPath = resolveBotWorkspacePath(computerMode, bot.id, input.path);
        const shouldDeleteCreated =
          Boolean(snapshotJson.createdNew) ||
          snapshotJson.content === null ||
          Boolean(input.createdNew);

        if (shouldDeleteCreated) {
          for await (const _ev of deps.sandbox.execute(
            computerRef,
            { argv: ["rm", "-f", "--", targetStoredPath], timeoutMs: 10_000 },
            ctx,
          )) {
            // Drain command completion events
          }
        } else {
          const restoredContent =
            typeof snapshotJson.content === "string" ? snapshotJson.content : "";
          await deps.sandbox.writeFile(
            computerRef,
            { path: targetStoredPath, content: new TextEncoder().encode(restoredContent) },
            ctx,
          );
        }

        const updatedBlocks = currentBlocks.map((block) =>
          block === diffBlock ? { ...block, rolledBack: true } : block,
        );
        await deps.prisma.message.update({
          where: { id: message.id },
          data: { blocks: updatedBlocks as never },
        });
        await deps.events.append({
          workspaceId: context.actor.workspaceId,
          threadId: bot.thread.id,
          botId: bot.id,
          type: "thread.message.updated",
          runId: message.runId ?? undefined,
          payload: { messageId: message.id, role: message.role, blocks: updatedBlocks },
        });

        return {
          ok: true as const,
          restored: true,
          deletedCreated: shouldDeleteCreated,
        };
      }),
      followUp: authed.threads.followUp.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread) throw new IsolationError();
        await assertTeachingSendAllowed(deps.prisma, context.actor.workspaceId, bot.id);
        // One atomic send — see threads/send for why this must serialize with clearThread.
        const sent = await deps.events.sendUserMessage({
          workspaceId: context.actor.workspaceId,
          threadId: bot.thread.id,
          botId: bot.id,
          userId: context.actor.userId,
          blocks: [{ kind: "text", text: input.text }],
          prompt: input.text,
          trigger: "follow_up",
          onlyIfIdle: true,
        });
        if (sent.runId) await deps.jobs.enqueue(runContinueJob(sent.runId));
        return { ok: true as const };
      }),
      answer: authed.threads.answer.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread) throw new IsolationError();
        const answered = await deps.events.answerRunInput({
          workspaceId: context.actor.workspaceId,
          threadId: bot.thread.id,
          botId: bot.id,
          runId: input.runId,
          messageId: input.messageId,
          answer: input.answer,
        });
        if (!answered) {
          throw new ORPCError("CONFLICT", {
            message: "This prompt is no longer awaiting an answer",
          });
        }
        await deps.jobs.enqueue(runContinueJob(input.runId));
        return { ok: true as const };
      }),
      markRead: authed.threads.markRead.handler(async ({ context, input }) => {
        await setThreadUnread(deps.prisma, context.actor, input.botId, false);
        return { ok: true as const };
      }),
      markUnread: authed.threads.markUnread.handler(async ({ context, input }) => {
        await setThreadUnread(deps.prisma, context.actor, input.botId, true);
        return { ok: true as const };
      }),
    },
    computer: {
      status: authed.computer.status.handler(async ({ context, input }) =>
        computerStatus(deps, context.actor, input.botId),
      ),
      boot: authed.computer.boot.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer) throw new IsolationError();
        if (bot.computer.state === "running" && bot.computer.providerRef) {
          scheduleComputerSleep(deps.jobs, bot.computer.id);
          return computerStatus(deps, context.actor, input.botId);
        }
        const ctx = computerContext(context.actor, bot.id, "boot");
        const manualRunId = `boot:${randomUUID()}`;
        let lease: ComputerExecutionLease | null;
        try {
          lease = await acquireComputerExecutionLease(deps.prisma, {
            computerId: bot.computer.id,
            runId: manualRunId,
            botId: bot.id,
          });
        } catch (error) {
          if (error instanceof ComputerBusyError) {
            throw new ORPCError("CONFLICT", { message: "Computer is busy" });
          }
          throw error;
        }
        try {
          await provisionComputer(deps, bot.computer.id, {
            ...ctx,
            screenLeaseId: screenLeaseIdForRun(lease, manualRunId),
          });
          scheduleComputerSleep(deps.jobs, bot.computer.id);
        } finally {
          await releaseComputerExecutionLease(deps.prisma, lease);
        }
        return computerStatus(deps, context.actor, input.botId);
      }),
      stop: authed.computer.stop.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer) throw new IsolationError();
        const now = new Date();
        const claimed = await deps.prisma.computer.updateMany({
          where: {
            id: bot.computer.id,
            state: { not: "suspending" },
            executionLeases: {
              none: { botId: { not: bot.id }, expiresAt: { gt: now } },
            },
          },
          data: { state: "suspending" },
        });
        if (claimed.count !== 1) {
          throw new ORPCError("CONFLICT", {
            message: "Other Team bots are still using this computer",
          });
        }
        const otherRun = await deps.prisma.run.findFirst({
          where: {
            botId: { not: bot.id },
            status: { in: [...ACTIVE_RUN_STATUSES] },
            bot: { computerId: bot.computer.id },
          },
          select: { id: true },
        });
        if (otherRun) {
          await deps.prisma.computer.updateMany({
            where: { id: bot.computer.id, state: "suspending" },
            data: { state: bot.computer.state },
          });
          throw new ORPCError("CONFLICT", {
            message: "Other Team bots are still using this computer",
          });
        }
        await deps.prisma.computerExecutionLease.deleteMany({
          where: { computerId: bot.computer.id, botId: bot.id },
        });
        try {
          if (bot.computer.providerRef) {
            const ctx = computerContext(context.actor, bot.id, "stop");
            const ref = toComputerRef(bot.computer);
            await checkpointAndRecordComputerWorkspace(deps, bot.computer, ref, ctx);
            await deps.sandbox.stop(ref, ctx);
          }
          await deps.prisma.computer.update({
            where: { id: bot.computer.id },
            data: {
              state: "stopped",
              controlHolder: "none",
              controlLeaseId: null,
              controlLeaseExpiresAt: null,
              controlBotId: null,
            },
          });
        } catch (error) {
          await deps.prisma.computer
            .updateMany({
              where: { id: bot.computer.id, state: "suspending" },
              data: { state: "error" },
            })
            .catch(() => undefined);
          throw error;
        }
        await deps.jobs.cancel(computerControlExpireJobKey(bot.computer.id));
        return computerStatus(deps, context.actor, input.botId);
      }),
      takeover: authed.computer.takeover.handler(async ({ context, input }) => {
        let bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer?.providerRef || bot.computer.state !== "running") {
          throw new ORPCError("BAD_REQUEST", { message: "computer must be running" });
        }
        if (hasActiveComputerControl(bot.computer) && bot.computer.controlBotId === bot.id) {
          await scheduleComputerControlExpiry(
            deps.jobs,
            bot.computer.id,
            bot.computer.controlLeaseId!,
            bot.computer.controlLeaseExpiresAt!,
          );
          return {
            leaseId: bot.computer.controlLeaseId!,
            expiresAt: bot.computer.controlLeaseExpiresAt!.toISOString(),
          };
        }
        if (hasActiveComputerControl(bot.computer) && bot.computer.controlBotId !== bot.id) {
          const previousBotId = bot.computer.controlBotId!;
          await deps.sandbox.setScreenControl?.(
            toComputerRef(bot.computer),
            false,
            computerContext(context.actor, previousBotId, "screen.release"),
            bot.computer.controlLeaseId ?? undefined,
          );
          await deps.prisma.computer.updateMany({
            where: { id: bot.computer.id, controlLeaseId: bot.computer.controlLeaseId },
            data: {
              controlHolder: "none",
              controlLeaseId: null,
              controlLeaseExpiresAt: null,
              controlBotId: null,
            },
          });
          bot = await repos.getBot(context.actor, input.botId);
          if (!bot.computer) throw new IsolationError();
        }
        if (bot.computer.controlLeaseId) {
          await expireComputerControl(deps, bot.computer.id, bot.computer.controlLeaseId);
          bot = await repos.getBot(context.actor, input.botId);
        }
        if (!bot.computer) throw new IsolationError();

        const executionLease = await deps.prisma.computerExecutionLease.findUnique({
          where: { computerId_botId: { computerId: bot.computer.id, botId: bot.id } },
        });
        const executionLeaseActive = Boolean(
          executionLease && executionLease.expiresAt.getTime() > Date.now(),
        );
        const executionRun = executionLease
          ? await deps.prisma.run.findUnique({
              where: { id: executionLease.runId },
              select: { botId: true, status: true },
            })
          : null;
        const executionRunActive = Boolean(
          executionRun && ACTIVE_RUN_STATUSES.some((status) => status === executionRun.status),
        );
        const waitingForTakeover =
          executionRun?.botId === bot.id && executionRun.status === "waiting_takeover";
        if (executionLease && !waitingForTakeover && (executionLeaseActive || executionRunActive)) {
          throw new ORPCError("CONFLICT", { message: "Stop the bot first" });
        }
        if (executionLease && !executionLeaseActive && !executionRunActive) {
          await deps.prisma.computerExecutionLease.deleteMany({
            where: { id: executionLease.id },
          });
        }

        const leaseId = randomUUID();
        const expiresAt = new Date(Date.now() + takeoverLeaseMs());
        const granted = await deps.prisma.computer.updateMany({
          where: {
            id: bot.computer.id,
            controlHolder: { not: "user" },
            controlLeaseId: null,
          },
          data: {
            controlHolder: "user",
            controlLeaseId: leaseId,
            controlLeaseExpiresAt: expiresAt,
            controlBotId: bot.id,
            state: "running",
          },
        });
        if (granted.count !== 1) {
          const current = await deps.prisma.computer.findUniqueOrThrow({
            where: { id: bot.computer.id },
          });
          if (!hasActiveComputerControl(current)) throw new ORPCError("CONFLICT");
          await scheduleComputerControlExpiry(
            deps.jobs,
            current.id,
            current.controlLeaseId!,
            current.controlLeaseExpiresAt!,
          );
          return {
            leaseId: current.controlLeaseId!,
            expiresAt: current.controlLeaseExpiresAt!.toISOString(),
          };
        }
        try {
          await scheduleComputerControlExpiry(deps.jobs, bot.computer.id, leaseId, expiresAt);
        } catch (error) {
          await deps.prisma.computer.updateMany({
            where: { id: bot.computer.id, controlLeaseId: leaseId },
            data: {
              controlHolder: "none",
              controlLeaseId: null,
              controlLeaseExpiresAt: null,
              controlBotId: null,
            },
          });
          throw error;
        }
        if (bot.thread) {
          await deps.events.append({
            workspaceId: context.actor.workspaceId,
            threadId: bot.thread.id,
            botId: bot.id,
            type: "computer.takeover.granted",
            payload: { leaseId },
          });
        }
        scheduleComputerSleep(deps.jobs, bot.computer.id);
        return { leaseId, expiresAt: expiresAt.toISOString() };
      }),
      release: authed.computer.release.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer) throw new IsolationError();
        const controlBotId = bot.computer.controlBotId ?? bot.id;
        const storedControlBot =
          controlBotId === bot.id
            ? bot
            : await deps.prisma.bot.findFirst({
                where: {
                  id: controlBotId,
                  workspaceId: context.actor.workspaceId,
                  userId: context.actor.userId,
                },
                include: { thread: true },
              });
        const controlBot = storedControlBot ?? bot;
        const controlChanged =
          bot.computer?.controlHolder !== "bot" ||
          bot.computer.controlLeaseId !== null ||
          bot.computer.controlLeaseExpiresAt !== null;
        const shouldRevokeUserControl =
          bot.computer?.controlHolder === "user" || Boolean(bot.computer?.controlLeaseId);
        if (bot.computer?.providerRef && shouldRevokeUserControl) {
          await deps.sandbox.setScreenControl?.(
            toComputerRef(bot.computer),
            false,
            computerContext(context.actor, bot.id, "screen.release"),
            bot.computer.controlLeaseId ?? undefined,
          );
        }
        await deps.jobs.cancel(computerControlExpireJobKey(bot.computer.id));
        await deps.prisma.computer.update({
          where: { id: bot.computer.id },
          data: {
            controlHolder: "bot",
            controlLeaseId: null,
            controlLeaseExpiresAt: null,
            controlBotId: null,
          },
        });
        if (controlBot.thread && controlChanged) {
          await deps.events.append({
            workspaceId: context.actor.workspaceId,
            threadId: controlBot.thread.id,
            botId: controlBot.id,
            type: "computer.takeover.released",
            payload: { holder: "bot", reason: "released" },
          });
        }
        const waiting = await deps.prisma.run.findFirst({
          where: { botId: controlBot.id, status: "waiting_takeover" },
          orderBy: { createdAt: "desc" },
        });
        if (waiting) await deps.jobs.enqueue(runContinueJob(waiting.id));
        scheduleComputerSleep(deps.jobs, bot.computer.id);
        return { ok: true as const };
      }),
      input: authed.computer.input.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const computer = bot.computer;
        if (!computer || !hasActiveComputerControl(computer) || computer.controlBotId !== bot.id) {
          await expireStaleComputerControl(deps, computer);
          throw new ORPCError("FORBIDDEN");
        }
        if (!computer.providerRef) return { ok: true as const };
        const mapped =
          input.kind === "key"
            ? { kind: "key" as const, key: String(input.payload.key ?? "") }
            : input.kind === "clipboard"
              ? { kind: "clipboard" as const, text: String(input.payload.text ?? "") }
              : input.kind === "scroll"
                ? {
                    kind: "scroll" as const,
                    direction:
                      input.payload.direction === "up" ? ("up" as const) : ("down" as const),
                    amount: Number(input.payload.amount ?? 3),
                  }
                : {
                    kind: "pointer" as const,
                    x: Number(input.payload.x ?? 0),
                    y: Number(input.payload.y ?? 0),
                    button: (input.payload.button as "left" | "right" | undefined) ?? "left",
                    type:
                      (input.payload.type as "move" | "down" | "up" | "click" | undefined) ??
                      "click",
                  };
        const outcome = await taughtSkills.recordInput(context.actor, bot.id, mapped);
        if (outcome === "stale") return { ok: true as const };
        if (outcome !== "recorded") {
          await applyTeachingDesktopInput(
            deps.sandbox,
            computer,
            mapped,
            computerContext(context.actor, bot.id, "input"),
          );
        }
        await deps.prisma.computer.updateMany({
          where: { id: computer.id, state: "running" },
          data: { updatedAt: new Date() },
        });
        scheduleComputerSleep(deps.jobs, computer.id);
        return { ok: true as const };
      }),
      files: authed.computer.files.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer) throw new IsolationError();
        const computer = bot.computer;
        const computerMode = parseComputerMode(computer.scope);
        const ctx = computerContext(context.actor, bot.id, "files");
        const storedPath = resolveBotWorkspacePath(computerMode, bot.id, input.path);
        let entries: Awaited<ReturnType<SandboxProvider["listFiles"]>>;
        if (computer.state === "running" && computer.providerRef) {
          await deps.prisma.computer.updateMany({
            where: { id: computer.id, state: "running" },
            data: { updatedAt: new Date() },
          });
          scheduleComputerSleep(deps.jobs, computer.id);
          entries = await deps.sandbox.listFiles(toComputerRef(computer), storedPath, ctx);
        } else {
          entries = await deps.home.list(computer.homeKey, storedPath, ctx);
        }
        return entries.map((entry) => ({
          ...entry,
          path: displayBotWorkspacePath(computerMode, bot.id, input.path, entry.path),
        }));
      }),
      readFile: authed.computer.readFile.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer) throw new IsolationError();
        const computerMode = parseComputerMode(bot.computer.scope);
        const ctx = computerContext(context.actor, bot.id, "read");
        const storedPath = resolveBotWorkspacePath(computerMode, bot.id, input.path);
        let content: string;
        if (bot.computer.state === "running" && bot.computer.providerRef) {
          await deps.prisma.computer.updateMany({
            where: { id: bot.computer.id, state: "running" },
            data: { updatedAt: new Date() },
          });
          scheduleComputerSleep(deps.jobs, bot.computer.id);
          const bytes = await deps.sandbox.readFile(toComputerRef(bot.computer), storedPath, ctx, {
            maxBytes: MAX_COMPUTER_TEXT_FILE_BYTES,
          });
          content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } else {
          try {
            content = await deps.home.readFile(bot.computer.homeKey, storedPath, ctx, {
              maxBytes: MAX_COMPUTER_TEXT_FILE_BYTES,
            });
          } catch (error) {
            if (error instanceof Error && error.message.startsWith("agent home file exceeds ")) {
              throw new ORPCError("BAD_REQUEST", { message: "file is too large to preview" });
            }
            throw error;
          }
        }
        return { path: input.path, content };
      }),
      screenUrl: authed.computer.screenUrl.handler(async ({ context, input }) => {
        let bot = await repos.getBot(context.actor, input.botId);
        if (await expireStaleComputerControl(deps, bot.computer)) {
          bot = await repos.getBot(context.actor, input.botId);
        }
        if (
          !bot.computer?.providerRef ||
          (bot.computer.state !== "running" && bot.computer.state !== "booting")
        ) {
          return { url: null };
        }
        const session = await deps.sandbox.connectScreen(
          toComputerRef(bot.computer),
          {
            view: "stream",
            interactive:
              hasActiveComputerControl(bot.computer) && bot.computer.controlBotId === bot.id,
            controlToken:
              bot.computer.controlBotId === bot.id
                ? (bot.computer.controlLeaseId ?? undefined)
                : undefined,
          },
          await computerScreenContext(
            deps.prisma,
            context.actor,
            bot.computer.id,
            bot.id,
            "screen",
          ),
        );
        if (!session.url) return { url: null };
        scheduleComputerSleep(deps.jobs, bot.computer.id);
        const viewUrl = withViewOnly(
          session.url,
          !(hasActiveComputerControl(bot.computer) && bot.computer.controlBotId === bot.id),
        );
        return {
          url: addScreenProxyCapability(
            viewUrl,
            deps.env.screenProxySecret,
            deps.env.webOrigin,
            undefined,
            { proxyExternal: bot.computer.kind === "box" },
          ),
        };
      }),
      heartbeat: authed.computer.heartbeat.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (bot.computer?.state === "running" && bot.computer.providerRef) {
          await deps.prisma.computer.updateMany({
            where: { id: bot.computer.id, state: "running" },
            data: { updatedAt: new Date() },
          });
          await touchRunningComputer(
            { sandbox: deps.sandbox, jobs: deps.jobs },
            {
              id: bot.computer.id,
              homeKey: bot.computer.homeKey,
              providerRef: bot.computer.providerRef,
              kind: bot.computer.kind,
            },
          ).catch(() => undefined);
        }
        return { ok: true as const };
      }),
    },
    memory: {
      list: authed.memory.list.handler(async ({ context, input }) => {
        const docs = await deps.prisma.memoryDocument.findMany({
          where: {
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
            ...(input.botId ? { botId: input.botId } : {}),
            ...(input.scope ? { scope: input.scope } : {}),
          },
        });
        return docs.map((doc) => ({
          id: doc.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: doc.path,
          content: doc.content,
          revision: doc.revision,
          updatedAt: doc.updatedAt.toISOString(),
        }));
      }),
      update: authed.memory.update.handler(async ({ context, input }) => {
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
          },
        });
        if (!doc) throw new IsolationError();
        const updated = await deps.memory.commit(
          {
            scope: doc.scope as "bot" | "user",
            botId: doc.botId ?? undefined,
            path: doc.path,
            content: input.content,
          },
          {
            operationId: "mem",
            traceId: "mem",
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
            signal: new AbortController().signal,
          },
        );
        return {
          id: updated.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: updated.path,
          content: updated.content,
          revision: updated.revision,
          updatedAt: new Date().toISOString(),
        };
      }),
      exportMarkdown: authed.memory.exportMarkdown.handler(async ({ context, input }) => {
        const docs = await deps.prisma.memoryDocument.findMany({
          where: {
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
            ...(input.botId ? { botId: input.botId } : {}),
          },
        });
        return docs.map((d) => `# ${d.path}\n\n${d.content}`).join("\n\n");
      }),
    },
    routines: {
      list: authed.routines.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return listRoutinesDto(deps, context.actor, input.botId);
      }),
      create: authed.routines.create.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const row = await deps.prisma.routine.create({
          data: {
            workspaceId: context.actor.workspaceId,
            botId: input.botId,
            userId: context.actor.userId,
            name: input.name,
            prompt: input.prompt,
            cron: input.cron,
            timezone: input.timezone,
            notify: input.notify,
            active: input.active,
            nextRunAt: input.active ? nextCronDate(input.cron, new Date(), input.timezone) : null,
          },
        });
        if (bot.thread) {
          await deps.events.append({
            workspaceId: context.actor.workspaceId,
            threadId: bot.thread.id,
            botId: bot.id,
            type: "routine.created",
            payload: { name: row.name },
          });
        }
        if (row.active && row.nextRunAt) {
          await deps.jobs.enqueue(routineWakeupJob(row.id, row.nextRunAt));
        }
        return mapRoutine(row);
      }),
      update: authed.routines.update.handler(async ({ context, input }) => {
        const existing = await deps.prisma.routine.findFirst({
          where: {
            id: input.routineId,
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
          },
        });
        if (!existing) throw new IsolationError();
        const active = input.active ?? existing.active;
        const cron = input.cron ?? existing.cron;
        const timezone = input.timezone ?? existing.timezone;
        const scheduleChanged =
          (!existing.active && active) ||
          (input.cron !== undefined && input.cron !== existing.cron) ||
          (input.timezone !== undefined && input.timezone !== existing.timezone);
        const nextRunAt = !active
          ? null
          : scheduleChanged || !existing.nextRunAt
            ? nextCronDate(cron, new Date(), timezone)
            : existing.nextRunAt;
        const row = await deps.prisma.routine.update({
          where: { id: existing.id },
          data: {
            name: input.name,
            prompt: input.prompt,
            cron: input.cron,
            timezone: input.timezone,
            active: input.active,
            notify: input.notify,
            nextRunAt,
          },
        });
        const bot = await repos.getBot(context.actor, row.botId);
        if (bot.thread) {
          await deps.events.append({
            workspaceId: context.actor.workspaceId,
            threadId: bot.thread.id,
            botId: bot.id,
            type: "routine.updated",
            payload: { routineId: row.id, active: row.active },
          });
        }
        const scheduleNeedsSync =
          existing.active !== row.active ||
          scheduleChanged ||
          (!existing.nextRunAt && !!row.nextRunAt);
        if (scheduleNeedsSync) {
          if (row.active && row.nextRunAt) {
            await deps.jobs.enqueue(routineWakeupJob(row.id, row.nextRunAt));
          } else {
            await deps.jobs.cancel(routineJobKey(row.id));
          }
        }
        return mapRoutine(row);
      }),
      remove: authed.routines.remove.handler(async ({ context, input }) => {
        const existing = await deps.prisma.routine.findFirst({
          where: { id: input.routineId, workspaceId: context.actor.workspaceId },
        });
        if (!existing) throw new IsolationError();
        await deps.prisma.routine.delete({ where: { id: existing.id } });
        await deps.jobs.cancel(routineJobKey(existing.id));
        return { ok: true as const };
      }),
      testRun: authed.routines.testRun.handler(async ({ context, input }) => {
        const routine = await deps.prisma.routine.findFirst({
          where: { id: input.routineId, workspaceId: context.actor.workspaceId },
        });
        if (!routine) throw new IsolationError();
        const bot = await repos.getBot(context.actor, routine.botId);
        if (!bot.thread) throw new IsolationError();
        const task = await deps.prisma.task.create({
          data: {
            workspaceId: context.actor.workspaceId,
            botId: bot.id,
            threadId: bot.thread.id,
            userId: context.actor.userId,
            prompt: routine.prompt,
            status: "queued",
          },
        });
        const run = await deps.prisma.run.create({
          data: {
            workspaceId: context.actor.workspaceId,
            botId: bot.id,
            threadId: bot.thread.id,
            taskId: task.id,
            userId: context.actor.userId,
            status: "queued",
            trigger: "routine",
          },
        });
        await deps.jobs.enqueue(runContinueJob(run.id));
        return { runId: run.id };
      }),
    },
    skills: {
      list: authed.skills.list.handler(async ({ context, input }) =>
        skills.list(context.actor, input),
      ),
      get: authed.skills.get.handler(async ({ context, input }) =>
        skills.get(context.actor, input),
      ),
      create: authed.skills.create.handler(async ({ context, input }) =>
        skills.create(context.actor, input),
      ),
      update: authed.skills.update.handler(async ({ context, input }) =>
        skills.update(context.actor, input),
      ),
      delete: authed.skills.delete.handler(async ({ context, input }) =>
        skills.delete(context.actor, input),
      ),
      uploadMarkdown: authed.skills.uploadMarkdown.handler(async ({ context, input }) =>
        skills.uploadMarkdown(context.actor, input),
      ),
      assignToBot: authed.skills.assignToBot.handler(async ({ context, input }) =>
        skills.assignToBot(context.actor, input),
      ),
      getBotSkills: authed.skills.getBotSkills.handler(async ({ context, input }) =>
        skills.getBotSkills(context.actor, input),
      ),
      searchCatalog: authed.skills.searchCatalog.handler(async ({ context, input }) =>
        skills.searchCatalog(context.actor, input),
      ),
      recommendForBot: authed.skills.recommendForBot.handler(async ({ context, input }) =>
        skills.recommendForBot(context.actor, input),
      ),
    },
    taughtSkills: {
      list: authed.taughtSkills.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return taughtSkills.list(context.actor, input.botId);
      }),
      get: authed.taughtSkills.get.handler(async ({ context, input }) =>
        taughtSkills.get(context.actor, input.skillId),
      ),
      start: authed.taughtSkills.start.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return taughtSkills.start(context.actor, input.botId, input.goal);
      }),
      appendEvent: authed.taughtSkills.appendEvent.handler(async ({ context, input }) =>
        taughtSkills.appendEvent(context.actor, input.skillId, input.event),
      ),
      snapshot: authed.taughtSkills.snapshot.handler(async ({ context, input }) =>
        taughtSkills.snapshot(context.actor, input.skillId),
      ),
      stop: authed.taughtSkills.stop.handler(async ({ context, input }) =>
        taughtSkills.stop(context.actor, input.skillId),
      ),
      updateDraft: authed.taughtSkills.updateDraft.handler(async ({ context, input }) =>
        taughtSkills.updateDraft(context.actor, input.skillId, {
          name: input.name,
          playbook: input.playbook,
        }),
      ),
      save: authed.taughtSkills.save.handler(async ({ context, input }) =>
        taughtSkills.save(context.actor, input.skillId, input.name),
      ),
      testRun: authed.taughtSkills.testRun.handler(async ({ context, input }) =>
        taughtSkills.testRun(context.actor, input.skillId, input.prompt),
      ),
      remove: authed.taughtSkills.remove.handler(async ({ context, input }) =>
        taughtSkills.remove(context.actor, input.skillId),
      ),
    },
    capabilities: {
      list: authed.capabilities.list.handler(async ({ context }) => {
        const rows = await deps.prisma.capabilityInstall.findMany({
          where: { workspaceId: context.actor.workspaceId, userId: context.actor.userId },
        });
        return rows.map((row) => ({
          id: row.id,
          kind: row.kind as "skill" | "plugin" | "mcp" | "connection",
          name: row.name,
          source: row.source,
          version: row.version,
          digest: row.digest,
          config: row.config as Record<string, unknown>,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      install: authed.capabilities.install.handler(async ({ context, input }) => {
        const row = await deps.prisma.capabilityInstall.create({
          data: {
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
            kind: input.kind,
            name: input.name,
            source: input.source,
            config: input.config as Prisma.InputJsonValue,
            digest: "sha256:local",
            version: "0.0.0",
          },
        });
        return {
          id: row.id,
          kind: row.kind as "skill" | "plugin" | "mcp" | "connection",
          name: row.name,
          source: row.source,
          version: row.version,
          digest: row.digest,
          config: row.config as Record<string, unknown>,
          createdAt: row.createdAt.toISOString(),
        };
      }),
      remove: authed.capabilities.remove.handler(async ({ context, input }) => {
        await deps.prisma.capabilityInstall.deleteMany({
          where: {
            id: input.id,
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
          },
        });
        return { ok: true as const };
      }),
    },
    connections: {
      catalog: authed.connections.catalog.handler(async ({ context, input }) => {
        if (!deps.composio) return [];
        try {
          return await deps.composio.catalog(context.actor.userId, input.query);
        } catch {
          return [];
        }
      }),
      list: authed.connections.list.handler(async ({ context }) => {
        const rows = await deps.prisma.connection.findMany({
          where: { workspaceId: context.actor.workspaceId, userId: context.actor.userId },
        });
        return rows.map((row) => ({
          id: row.id,
          provider: row.provider,
          displayName: row.displayName,
          status: row.status as "pending" | "connected" | "revoked" | "error",
          capabilities: [],
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      begin: authed.connections.begin.handler(async ({ context, input }) => {
        const row = await deps.prisma.connection.create({
          data: {
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
            provider: input.provider,
            displayName: input.displayName,
            status: "pending",
          },
        });
        if (!deps.composio) {
          return { connectionId: row.id, authorizationUrl: null };
        }
        try {
          const auth = await deps.composio.begin(
            { provider: input.provider, redirectUrl: `${deps.env.webOrigin}/app` },
            {
              operationId: "connections.begin",
              traceId: "connections.begin",
              workspaceId: context.actor.workspaceId,
              userId: context.actor.userId,
              signal: new AbortController().signal,
            },
          );
          await deps.prisma.connection.update({
            where: { id: row.id },
            data: {
              status: auth.authorizationUrl ? "pending" : "connected",
              providerRef: auth.state || null,
              metadata: { state: auth.state },
            },
          });
          return { connectionId: row.id, authorizationUrl: auth.authorizationUrl };
        } catch (error) {
          await deps.prisma.connection.update({
            where: { id: row.id },
            data: { status: "error" },
          });
          throw new ORPCError("BAD_REQUEST", { message: sanitizeComposioError(error) });
        }
      }),
      complete: authed.connections.complete.handler(async ({ context, input }) => {
        const existing = await deps.prisma.connection.findFirst({
          where: {
            id: input.connectionId,
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
          },
        });
        if (!existing) throw new IsolationError();
        if (deps.composio) {
          const ready = await deps.composio.connectionReady(
            context.actor.userId,
            existing.provider,
          );
          if (ready) {
            await deps.prisma.connection.update({
              where: { id: existing.id },
              data: { status: "connected" },
            });
          }
        } else {
          await deps.prisma.connection.update({
            where: { id: existing.id },
            data: { status: "connected" },
          });
        }
        const row = await deps.prisma.connection.findFirstOrThrow({ where: { id: existing.id } });
        return {
          id: row.id,
          provider: row.provider,
          displayName: row.displayName,
          status: row.status as "pending" | "connected" | "revoked" | "error",
          capabilities: [],
          createdAt: row.createdAt.toISOString(),
        };
      }),
      revoke: authed.connections.revoke.handler(async ({ context, input }) => {
        const row = await deps.prisma.connection.findFirst({
          where: {
            id: input.connectionId,
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
          },
        });
        if (row && deps.composio) {
          await deps.composio.revoke(row.provider, {
            operationId: "connections.revoke",
            traceId: "connections.revoke",
            workspaceId: context.actor.workspaceId,
            userId: context.actor.userId,
            signal: new AbortController().signal,
          });
        }
        await deps.prisma.connection.updateMany({
          where: { id: input.connectionId, workspaceId: context.actor.workspaceId },
          data: { status: "revoked" },
        });
        return { ok: true as const };
      }),
    },
    artifacts: {
      list: authed.artifacts.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        const rows = await deps.prisma.artifact.findMany({
          where: { botId: input.botId, workspaceId: context.actor.workspaceId },
        });
        return rows.map((row) => ({
          id: row.id,
          botId: row.botId,
          runId: row.runId,
          name: row.name,
          mimeType: row.mimeType,
          size: row.size,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      create: authed.artifacts.create.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        try {
          return await createOwnedArtifact(deps, context.actor, input);
        } catch (error) {
          if (error instanceof AttachmentValidationError) {
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          }
          throw error;
        }
      }),
      get: authed.artifacts.get.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        try {
          return await getOwnedArtifact(deps, context.actor, input);
        } catch (error) {
          if (error instanceof IsolationError) throw error;
          throw error;
        }
      }),
    },
    usage: {
      list: authed.usage.list.handler(async ({ context }) => {
        const rows = await deps.prisma.usageRecord.findMany({
          where: { workspaceId: context.actor.workspaceId, userId: context.actor.userId },
          orderBy: { createdAt: "desc" },
          take: 100,
        });
        return rows.map((row) => ({
          id: row.id,
          botId: row.botId,
          runId: row.runId,
          provider: row.provider,
          model: row.model,
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      summary: authed.usage.summary.handler(async ({ context }) => {
        const result = await deps.prisma.usageRecord.aggregate({
          where: { workspaceId: context.actor.workspaceId, userId: context.actor.userId },
          _sum: { inputTokens: true, outputTokens: true },
          _count: { _all: true },
        });
        return {
          inputTokens: result._sum.inputTokens ?? 0,
          outputTokens: result._sum.outputTokens ?? 0,
          runs: result._count._all,
        };
      }),
    },
    sentinel: {
      report: authed.sentinel.report.handler(async ({ context }) => {
        // Diagnostic de santé Zéro-LLM ($0.00) agrégeant les effets MCP, appels d'outils en lecture et exécutions
        const [recentRuns, recentEffects, recentToolEvents] = await Promise.all([
          deps.prisma.run.findMany({
            where: { workspaceId: context.actor.workspaceId },
            orderBy: { createdAt: "desc" },
            take: 120,
            select: {
              id: true,
              status: true,
              error: true,
              createdAt: true,
            },
          }),
          deps.prisma.externalEffect?.findMany
            ? deps.prisma.externalEffect.findMany({
                where: { workspaceId: context.actor.workspaceId },
                orderBy: { createdAt: "desc" },
                take: 200,
                select: {
                  kind: true,
                  idempotencyKey: true,
                  status: true,
                  result: true,
                  createdAt: true,
                },
              })
            : Promise.resolve([]),
          deps.prisma.event?.findMany
            ? deps.prisma.event.findMany({
                where: {
                  workspaceId: context.actor.workspaceId,
                  type: "agent.tool.called",
                },
                orderBy: { createdAt: "desc" },
                take: 200,
                select: {
                  payload: true,
                  createdAt: true,
                },
              })
            : Promise.resolve([]),
        ]);

        const seenExecutionIds = new Set<string>();
        const effectLogs: TelemetryLogEntry[] = recentEffects.map((eff) => {
          if (eff.idempotencyKey) seenExecutionIds.add(eff.idempotencyKey);
          const resObj =
            eff.result && typeof eff.result === "object" && !Array.isArray(eff.result)
              ? (eff.result as Record<string, unknown>)
              : undefined;
          const errStr = typeof resObj?.error === "string" ? resObj.error : undefined;
          const ok = eff.status === "completed" && !errStr;
          return {
            toolName: eff.kind,
            ok,
            error:
              errStr ?? (eff.status !== "completed" ? `Effect status: ${eff.status}` : undefined),
            timestamp: eff.createdAt,
          };
        });

        const readOnlyToolLogs: TelemetryLogEntry[] = [];
        for (const ev of recentToolEvents) {
          const payload =
            ev.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload)
              ? (ev.payload as Record<string, unknown>)
              : undefined;
          const toolName = typeof payload?.name === "string" ? payload.name : "";
          const executionId = typeof payload?.executionId === "string" ? payload.executionId : "";
          if (!toolName || (executionId && seenExecutionIds.has(executionId))) continue;
          readOnlyToolLogs.push({
            toolName,
            ok: true,
            timestamp: ev.createdAt,
          });
        }

        const runLogs: TelemetryLogEntry[] = recentRuns
          .filter((r) => r.status === "completed" || r.status === "failed")
          .map((r) => ({
            toolName: "run_execution",
            ok: r.status === "completed",
            error: r.error ?? undefined,
            timestamp: r.createdAt,
          }));

        const [baseReport, omnirouteHealth] = await Promise.all([
          Promise.resolve(
            analyzeSentinelTelemetry([...effectLogs, ...readOnlyToolLogs, ...runLogs]),
          ),
          probeOmniRouteHealth(),
        ]);

        return {
          ...baseReport,
          gateways: {
            omniroute: omnirouteHealth,
            openrouter: {
              configured: Boolean(
                deps.env.openRouterKey?.trim() || process.env.OPENROUTER_API_KEY?.trim(),
              ),
            },
          },
          configuredConnectors: getConnectorReadinessMap(process.env),
        };
      }),
    },
    diagnostics: {
      runDeepCheck: authed.diagnostics.runDeepCheck.handler(async () =>
        runDeepSelfDiagnostics({
          prisma: deps.prisma,
          dataDir: deps.dataDir,
        }),
      ),
      reportClientError: authed.diagnostics.reportClientError.handler(async ({ input }) => {
        const incident = recordDiagnosticIncident({
          severity: "error",
          layer: "web_client",
          code: input.code || "CLIENT_UI_EXCEPTION",
          title: input.title,
          message: input.componentHint
            ? `${input.message} [Composant: ${input.componentHint}]`
            : input.message,
          stack: input.stack,
          dataDir: deps.dataDir,
          context: {
            route: input.route,
            userAgent: input.userAgent,
          },
        });
        return { ok: true as const, incidentId: incident.id };
      }),
      clearIncidents: authed.diagnostics.clearIncidents.handler(async () => ({
        ok: true as const,
        cleared: clearRecordedIncidents(deps.dataDir),
      })),
    },
    export: {
      bot: authed.export.bot.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread || !bot.computer) throw new IsolationError();
        const homeKey = bot.computer.homeKey;
        const exportContext = {
          operationId: "export",
          traceId: "export",
          workspaceId: context.actor.workspaceId,
          userId: context.actor.userId,
          signal: new AbortController().signal,
        };
        const [memory, routines, files, history] = await Promise.all([
          deps.prisma.memoryDocument.findMany({
            where: { botId: input.botId, workspaceId: context.actor.workspaceId },
          }),
          deps.prisma.routine.findMany({
            where: { botId: input.botId, workspaceId: context.actor.workspaceId },
          }),
          (async () => {
            const exported: Array<{ path: string; content: string }> = [];
            for await (const file of deps.home.exportHome(homeKey, exportContext)) {
              exported.push({
                path: file.path,
                content: new TextDecoder().decode(file.content),
              });
            }
            return exported;
          })(),
          loadAllMessages(deps.prisma, bot.thread.id, EXPORT_MESSAGE_PAGE_SIZE),
        ]);
        return {
          version: 1 as const,
          exportedAt: new Date().toISOString(),
          bot: {
            name: bot.name,
            title: bot.title,
            description: bot.description,
            instructions: bot.instructions,
          },
          memory: memory.map((m) => ({ path: m.path, content: m.content })),
          routines: routines.map((r) => ({
            name: r.name,
            prompt: r.prompt,
            cron: r.cron,
            timezone: r.timezone,
          })),
          files,
          history,
        };
      }),
    },
    notifications: {
      registerPush: authed.notifications.registerPush.handler(async ({ context, input }) => {
        await savePushToken(deps.dataDir, context.actor.userId, input.token);
        return { ok: true as const };
      }),
    },
    search: {
      query: authed.search.query.handler(async ({ context, input }) => ({
        hits: await queryWorkspaceSearch(deps.prisma, context.actor, input.q),
      })),
    },
    voice: {
      catalog: authed.voice.catalog.handler(async () => listVoiceCatalog()),
      status: authed.voice.status.handler(async ({ context }) => {
        const cred = await findDefaultVoiceCredential(deps.prisma, context.actor);
        return toVoiceStatus(cred);
      }),
      credentials: authed.voice.credentials.handler(async ({ context }) => {
        const rows = await deps.prisma.userVoiceCredential.findMany({
          where: { userId: context.actor.userId, workspaceId: context.actor.workspaceId },
          orderBy: newestVoiceCredentialOrder,
        });
        return rows.map(toVoiceCredential);
      }),
      connect: authed.voice.connect.handler(async ({ context, input }) =>
        persistVoiceCredential(deps, context.actor, {
          provider: input.provider,
          plaintext: input.apiKey,
          voiceId: input.voiceId,
          signal: context.signal,
        }),
      ),
      setVoice: authed.voice.setVoice.handler(async ({ context, input }) => {
        const cred = await withSerializableRetry(() =>
          deps.prisma.$transaction(
            async (tx) => {
              const found = input.provider
                ? await tx.userVoiceCredential.findUnique({
                    where: {
                      userId_workspaceId_provider: {
                        userId: context.actor.userId,
                        workspaceId: context.actor.workspaceId,
                        provider: input.provider,
                      },
                    },
                  })
                : await tx.userVoiceCredential.findFirst({
                    where: {
                      userId: context.actor.userId,
                      workspaceId: context.actor.workspaceId,
                      isDefault: true,
                    },
                    orderBy: newestVoiceCredentialOrder,
                  });
              if (!found) {
                throw new ORPCError("BAD_REQUEST", { message: "Connect a voice provider first." });
              }
              // Picking a voice also makes its provider the one speak/transcribe use.
              await tx.userVoiceCredential.updateMany({
                where: {
                  userId: context.actor.userId,
                  workspaceId: context.actor.workspaceId,
                  id: { not: found.id },
                },
                data: { isDefault: false },
              });
              return tx.userVoiceCredential.update({
                where: { id: found.id },
                data: { voiceId: input.voiceId, isDefault: true },
              });
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          ),
        );
        return toVoiceStatus(cred);
      }),
      voices: authed.voice.voices.handler(async ({ context, input }) => {
        const loaded = await loadDefaultVoiceCredential(deps, context.actor);
        if (!loaded) return [];
        const providerId = input.provider ?? loaded.cred.provider;
        const row =
          providerId === loaded.cred.provider
            ? loaded
            : await loadVoiceCredential(deps, context.actor, providerId);
        if (!row) return [];
        return createVoiceProvider(row.cred.provider).listVoices(
          row.apiKey,
          voiceContext(context.actor, context.signal),
        );
      }),
      prepare: authed.voice.prepare.handler(async ({ context, input }) =>
        prepareVoice(deps, context.actor, input),
      ),
    },
    prompts: {
      compile: authed.prompts.compile.handler(async ({ input }) => {
        const omniKey = deps.env.omnirouteApiKey ?? process.env.OMNIROUTE_API_KEY;
        const omniUrl = deps.env.omnirouteBaseUrl ?? process.env.OMNIROUTE_BASE_URL;
        const useOmniRoute = Boolean(omniKey && omniUrl && !deps.env.openRouterKey);
        const compilerModel = useOmniRoute
          ? "combo/rakazo-reasoning"
          : process.env.OPENROUTER_MODEL || DEFAULT_PROMPT_COMPILER_MODEL;
        const promptCompiler = createPromptCompilerService({
          baseUrl: useOmniRoute ? omniUrl : undefined,
          apiKey: useOmniRoute ? omniKey : deps.env.openRouterKey,
          modelId: compilerModel,
        });
        const result = await promptCompiler.compile(input);
        if (result.telemetry) {
          recordPromptExecutionLogAsync(deps.prisma, {
            provider: useOmniRoute ? "omniroute" : "openrouter",
            model: compilerModel,
            levelUsed: result.levelUsed,
            promptTokens: result.telemetry.promptTokens,
            completionTokens: result.telemetry.completionTokens,
            cachedTokens: result.telemetry.cachedTokens,
            cacheHitRatio: result.telemetry.cacheHitRatio,
            durationMs: result.telemetry.durationMs,
          });
        }
        return result;
      }),
      arena: authed.prompts.arena.handler(async ({ input }) =>
        executePromptArena(input, {
          omnirouteBaseUrl: deps.env.omnirouteBaseUrl ?? process.env.OMNIROUTE_BASE_URL,
          omnirouteApiKey: deps.env.omnirouteApiKey ?? process.env.OMNIROUTE_API_KEY,
          openRouterApiKey: deps.env.openRouterKey ?? process.env.OPENROUTER_API_KEY,
        }),
      ),
    },
    a2a: {
      agentCard: authed.a2a.agentCard.handler(async () =>
        buildRakazoA2AAgentCard({ baseUrl: deps.env.webOrigin }),
      ),
      invokeExternal: authed.a2a.invokeExternal.handler(async ({ input }) =>
        invokeAcpExternalAgent(input),
      ),
    },
  });
}

async function snapshot(deps: RouterDeps, actor: Actor, botId: string): Promise<ThreadSnapshot> {
  const bot = await createRepos(deps.prisma).getBot(actor, botId);
  if (!bot.thread) throw new IsolationError();
  const [messagePage, run, last] = await Promise.all([
    loadMessagePage(deps.prisma, bot.thread.id, undefined, THREAD_MESSAGE_PAGE_SIZE),
    deps.prisma.run.findFirst({
      where: {
        botId,
        status: { in: [...ACTIVE_RUN_STATUSES] },
      },
      orderBy: { createdAt: "desc" },
    }),
    deps.prisma.event.findFirst({
      where: { threadId: bot.thread.id },
      orderBy: { seq: "desc" },
      select: { seq: true },
    }),
  ]);
  const liveEvents = run
    ? await deps.prisma.event.findMany({
        where: {
          threadId: bot.thread.id,
          runId: run.id,
          type: { in: ["thread.progress", "thread.subagent"] },
        },
        orderBy: { seq: "asc" },
      })
    : [];
  const projected = projectMessages(liveEvents);
  const persisted = messagePage.messages;
  const live = projected.filter((message) => {
    if (message.blocks.some((block) => block.kind === "progress")) return true;
    if (!message.id.startsWith("subagent:")) return false;
    return !persisted.some((row) =>
      row.blocks.some(
        (block) => block.kind === "subagent" && message.id === `subagent:${block.agentId}`,
      ),
    );
  });
  const messages = [...persisted, ...live];
  return {
    botId,
    threadId: bot.thread.id,
    cursor: last?.seq ?? -1,
    messages,
    olderCursor: messagePage.olderCursor,
    run: run
      ? {
          id: run.id,
          botId: run.botId,
          threadId: run.threadId,
          taskId: run.taskId,
          status: run.status as never,
          trigger: run.trigger as never,
          modelProvider: run.modelProvider,
          modelId: run.modelId,
          error: run.error,
          startedAt: run.startedAt?.toISOString() ?? null,
          completedAt: run.completedAt?.toISOString() ?? null,
        }
      : null,
    computer: toComputerStatus(botId, bot.computer),
  };
}

async function meDto(deps: RouterDeps, actor: Actor): Promise<Me> {
  const [user, cred, settings] = await Promise.all([
    deps.prisma.user.findUniqueOrThrow({ where: { id: actor.userId } }),
    findDefaultModelCredential(deps.prisma, actor),
    deps.prisma.deploymentSettings.findUnique({ where: { id: "default" } }),
  ]);
  const hasDeployment = Boolean(
    settings?.deploymentModelCredentialCipher || deps.env.openRouterKey,
  );
  return {
    userId: actor.userId,
    email: user.email,
    name: user.name,
    workspaceId: actor.workspaceId,
    isDeploymentOwner: actor.isDeploymentOwner,
    needsModel: !cred && !hasDeployment,
    defaultProvider: cred?.provider ?? settings?.defaultModelProvider ?? deps.env.defaultProvider,
    defaultModel: cred?.defaultModel ?? settings?.defaultModelId ?? deps.env.defaultModel,
    computerHost: computerHostFor(settings?.computerHost, deps.env.sandboxProvider),
    canChooseHostComputer: actor.isDeploymentOwner && deps.env.sandboxProvider === "docker",
  };
}

async function computerStatus(
  deps: RouterDeps,
  actor: Actor,
  botId: string,
): Promise<ComputerStatus> {
  const repos = createRepos(deps.prisma);
  let bot = await repos.getBot(actor, botId);
  if (await expireStaleComputerControl(deps, bot.computer)) {
    bot = await repos.getBot(actor, botId);
  }
  return toComputerStatus(botId, bot.computer);
}

async function expireStaleComputerControl(
  deps: RouterDeps,
  computer:
    | (NonNullable<Parameters<typeof hasActiveComputerControl>[0]> & { id: string })
    | null
    | undefined,
): Promise<boolean> {
  const leaseId = computer?.controlLeaseId;
  if (!leaseId || hasActiveComputerControl(computer)) return false;
  await expireComputerControl(deps, computer.id, leaseId).catch(() => undefined);
  return true;
}

async function computerScreenContext(
  prisma: PrismaClient,
  actor: Actor,
  computerId: string,
  botId: string,
  operationId: string,
): Promise<AdapterContext> {
  const context = computerContext(actor, botId, operationId);
  const lease = await prisma.computerExecutionLease.findUnique({
    where: { computerId_botId: { computerId, botId } },
    select: { runId: true, fence: true, expiresAt: true },
  });
  if (!lease || lease.expiresAt.getTime() <= Date.now()) return context;
  return { ...context, screenLeaseId: screenLeaseIdForRun(lease, lease.runId) };
}

function toComputerStatus(
  botId: string,
  computer: {
    kind: string;
    state: string;
    scope: string;
    controlHolder: string;
    controlBotId?: string | null;
    homeRevision: string;
  } | null,
): ComputerStatus {
  const state =
    computer?.state === "suspending"
      ? "running"
      : computer?.state === "stopped" ||
          computer?.state === "booting" ||
          computer?.state === "running" ||
          computer?.state === "suspended" ||
          computer?.state === "error"
        ? computer.state
        : "stopped";
  const screen = computerScreenSize(computer?.kind);
  return {
    botId,
    mode: computer?.scope === "dedicated" ? "dedicated" : "team",
    kind: (computer?.kind ?? "fake") as ComputerStatus["kind"],
    state,
    controlHolder: (computer?.controlHolder ?? "none") as ComputerStatus["controlHolder"],
    controlBotId: computer?.controlBotId ?? null,
    screenAvailable: state === "running" || state === "booting",
    screenWidth: screen.width,
    screenHeight: screen.height,
    homeRevision: computer?.homeRevision ?? null,
    busyBotName: null,
  };
}

async function deploymentDto(prisma: PrismaClient, sandboxProvider: string) {
  const settings = await prisma.deploymentSettings.findUnique({ where: { id: "default" } });
  return {
    ownerUserId: settings?.ownerUserId ?? null,
    signupsEnabled: settings?.signupsEnabled ?? true,
    signupAllowlist: settings?.signupAllowlist
      ? settings.signupAllowlist.split(",").filter(Boolean)
      : [],
    hasDeploymentModelCredential: Boolean(settings?.deploymentModelCredentialCipher),
    defaultProvider: settings?.defaultModelProvider ?? null,
    defaultModel: settings?.defaultModelId ?? null,
    computerHost: computerHostFor(settings?.computerHost, sandboxProvider),
    canChooseHostComputer: sandboxProvider === "docker",
  };
}

function computerHostFor(
  stored: string | null | undefined,
  sandboxProvider: string,
): "docker" | "this-mac" | null {
  if (sandboxProvider === "desktop") return "this-mac";
  if (sandboxProvider !== "docker") return null;
  if (stored === "this-mac" || stored === "docker") return stored;
  return null;
}

async function persistModelCredential(
  deps: RouterDeps,
  actor: Actor,
  input: {
    provider: string;
    plaintext: string;
    label?: string;
    modelId?: string;
    signal?: AbortSignal;
  },
) {
  throwIfAborted(input.signal);
  const stored = await deps.secrets.put(input.plaintext, {
    operationId: "cred",
    traceId: "cred",
    workspaceId: actor.workspaceId,
    userId: actor.userId,
    signal: input.signal ?? new AbortController().signal,
  });
  throwIfAborted(input.signal);
  const cred = await withSerializableRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        throwIfAborted(input.signal);
        const existing = await tx.userModelCredential.findFirst({
          where: {
            userId: actor.userId,
            workspaceId: actor.workspaceId,
            provider: input.provider,
          },
          orderBy: newestModelCredentialOrder,
        });
        throwIfAborted(input.signal);
        const secret = await tx.secret.create({
          data: {
            id: stored.id,
            userId: actor.userId,
            workspaceId: actor.workspaceId,
            kind: "model",
            ciphertext: stored.ciphertext,
          },
        });
        throwIfAborted(input.signal);
        await tx.userModelCredential.updateMany({
          where: { userId: actor.userId, workspaceId: actor.workspaceId },
          data: { isDefault: false },
        });
        throwIfAborted(input.signal);
        if (!existing) {
          const created = await tx.userModelCredential.create({
            data: {
              userId: actor.userId,
              workspaceId: actor.workspaceId,
              provider: input.provider,
              label: input.label ?? input.provider,
              secretId: secret.id,
              isDefault: true,
              defaultModel: input.modelId ?? deps.env.defaultModel,
            },
          });
          throwIfAborted(input.signal);
          return created;
        }
        const updated = await tx.userModelCredential.update({
          where: { id: existing.id },
          data: {
            label: input.label ?? input.provider,
            secretId: secret.id,
            isDefault: true,
            defaultModel: input.modelId ?? deps.env.defaultModel,
          },
        });
        throwIfAborted(input.signal);
        const sharedSecret = await tx.userModelCredential.count({
          where: { id: { not: existing.id }, secretId: existing.secretId },
        });
        throwIfAborted(input.signal);
        if (sharedSecret === 0) {
          await tx.secret.deleteMany({ where: { id: existing.secretId } });
          throwIfAborted(input.signal);
        }
        return updated;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
  return {
    id: cred.id,
    provider: cred.provider,
    label: cred.label,
    hasKey: true,
    isDefault: true,
  };
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new Error("Request cancelled");
}

function mapRoutine(row: {
  id: string;
  botId: string;
  name: string;
  prompt: string;
  cron: string;
  timezone: string;
  active: boolean;
  notify: boolean;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    botId: row.botId,
    name: row.name,
    prompt: row.prompt,
    cron: row.cron,
    timezone: row.timezone,
    active: row.active,
    notify: row.notify,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function listRoutinesDto(deps: RouterDeps, actor: Actor, botId: string) {
  const rows = await deps.prisma.routine.findMany({
    where: { botId, workspaceId: actor.workspaceId },
  });
  return rows.map(mapRoutine);
}

function withViewOnly(url: string, viewOnly: boolean) {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("view_only", viewOnly ? "true" : "false");
    return parsed.toString();
  } catch {
    const join = url.includes("?") ? "&" : "?";
    return `${url}${join}view_only=${viewOnly ? "true" : "false"}`;
  }
}

function duplicateBotName(name: string) {
  return `${name.slice(0, 75)} copy`;
}

async function setThreadUnread(prisma: PrismaClient, actor: Actor, botId: string, unread: boolean) {
  const result = await prisma.thread.updateMany({
    where: { botId, workspaceId: actor.workspaceId, userId: actor.userId },
    data: { unread },
  });
  if (result.count !== 1) throw new IsolationError();
}
