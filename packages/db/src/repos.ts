import {
  type Actor,
  BOT_COLORS,
  type Bot,
  type BotInferenceConfig,
  type InferenceUsageTag,
  type MessageBlock,
  normalizeOpenRouterModelId,
} from "@rakazo/contracts";
import type { PrismaClient } from "./client.js";
import { type ComputerMode, ensureComputerRecord, parseComputerMode } from "./computers.js";
import { createThreadMessageInTransaction } from "./messages.js";
import { IsolationError } from "./scope.js";

function mapBot(
  bot: {
    id: string;
    workspaceId: string;
    name: string;
    title: string;
    description: string;
    instructions: string;
    color: string;
    notifyOnFinish: boolean;
    pinned: boolean;
    archivedAt: Date | null;
    parentBotId: string | null;
    createdAt: Date;
    updatedAt: Date;
    thread: { id: string; unread: boolean } | null;
    computer: { scope: string } | null;
    voiceId?: string | null;
    autoSpeak?: boolean;
    metadata?: unknown;
  },
  preview = "",
  status = "idle",
): Bot {
  if (!bot.thread) {
    throw new IsolationError("Bot is missing its thread");
  }

  let meta: Record<string, unknown> = {};
  if (bot.metadata && typeof bot.metadata === "object") {
    meta = bot.metadata as Record<string, unknown>;
  } else if (typeof bot.metadata === "string") {
    try {
      const parsed = JSON.parse(bot.metadata);
      if (parsed && typeof parsed === "object") meta = parsed;
    } catch {}
  }

  const rawInference = (meta as any)?.inference ?? (bot as any)?.inference;
  let inference: BotInferenceConfig | undefined;
  if (rawInference && typeof rawInference === "object") {
    const inf = rawInference as Record<string, unknown>;
    const mode = inf.mode === "free" ? "free" : "premium";
    const model = mode === "premium" ? normalizeOpenRouterModelId(inf.model) : undefined;
    const executionMode =
      inf.executionMode === "plan" ? "plan" : inf.executionMode === "act" ? "act" : undefined;
    inference = {
      mode,
      tags: Array.isArray(inf.tags)
        ? inf.tags
            .filter(
              (t): t is InferenceUsageTag =>
                typeof t === "string" &&
                ["coding", "writing", "reasoning", "fast", "analysis"].includes(t as any),
            )
            .slice(0, 3)
        : [],
      ...(model ? { model } : {}),
      ...(executionMode ? { executionMode } : {}),
    };
  }

  return {
    id: bot.id,
    workspaceId: bot.workspaceId,
    name: bot.name,
    title: bot.title,
    description: bot.description,
    instructions: bot.instructions,
    color: bot.color,
    notifyOnFinish: bot.notifyOnFinish,
    pinned: bot.pinned,
    archivedAt: bot.archivedAt?.toISOString() ?? null,
    unread: bot.thread.unread,
    parentBotId: bot.parentBotId,
    threadId: bot.thread.id,
    preview,
    status,
    computerMode: bot.computer ? parseComputerMode(bot.computer.scope) : "team",
    createdAt: bot.createdAt.toISOString(),
    updatedAt: bot.updatedAt.toISOString(),
    voiceId: bot.voiceId ?? null,
    autoSpeak: bot.autoSpeak ?? false,
    metadata: meta,
    inference,
  };
}

export function createRepos(prisma: PrismaClient) {
  return {
    async listBots(actor: Actor, options: { archived?: boolean } = {}): Promise<Bot[]> {
      const bots = await prisma.bot.findMany({
        where: {
          workspaceId: actor.workspaceId,
          userId: actor.userId,
          archivedAt: options.archived ? { not: null } : null,
        },
        include: {
          thread: {
            include: {
              messages: { orderBy: { seq: "desc" }, take: 1 },
            },
          },
          runs: {
            where: {
              status: { in: ["running", "queued", "leased", "waiting_input", "waiting_takeover"] },
            },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
          computer: { select: { scope: true } },
        },
        orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      });
      return bots.map((bot) => {
        const blocks = (bot.thread?.messages[0]?.blocks ?? []) as Array<{
          kind?: string;
          text?: string;
        }>;
        const preview = blocks.find((block) => block.text)?.text ?? "";
        return mapBot(bot, preview, bot.runs[0]?.status ?? "idle");
      });
    },

    async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) {
      const bot = await prisma.bot.findFirst({
        where: {
          id: botId,
          workspaceId: actor.workspaceId,
          userId: actor.userId,
          ...(options.includeArchived ? {} : { archivedAt: null }),
        },
        include: { thread: true, computer: true },
      });
      if (!bot) throw new IsolationError();
      return bot;
    },

    async createBot(
      actor: Actor,
      input: {
        name: string;
        title: string;
        description: string;
        instructions: string;
        notifyOnFinish: boolean;
        color?: string;
        parentBotId?: string | null;
        computerMode?: ComputerMode;
        spawnKey?: string;
        metadata?: Record<string, unknown>;
        inference?: BotInferenceConfig;
        initialMessage?: {
          role: "user" | "bot" | "system";
          blocks: MessageBlock[];
          runId?: string;
        };
      },
    ): Promise<Bot> {
      let color = input.color;
      if (color === undefined) {
        const count = await prisma.bot.count({
          where: { workspaceId: actor.workspaceId, userId: actor.userId },
        });
        color = BOT_COLORS[count % BOT_COLORS.length] ?? BOT_COLORS[0];
      }

      const execMode =
        input.inference?.executionMode === "plan"
          ? "plan"
          : input.inference?.executionMode === "act"
            ? "act"
            : undefined;
      let resolvedInference: BotInferenceConfig | undefined =
        input.inference?.mode === "free"
          ? {
              mode: "free",
              tags: input.inference.tags ?? [],
              ...(execMode ? { executionMode: execMode } : {}),
            }
          : input.inference?.model || execMode
            ? {
                mode: input.inference?.mode ?? "premium",
                tags: input.inference?.tags ?? [],
                ...(normalizeOpenRouterModelId(input.inference?.model)
                  ? { model: normalizeOpenRouterModelId(input.inference?.model) }
                  : {}),
                ...(execMode ? { executionMode: execMode } : {}),
              }
            : input.inference;

      if (input.parentBotId) {
        const parent = await prisma.bot.findFirst({
          where: {
            id: input.parentBotId,
            workspaceId: actor.workspaceId,
            userId: actor.userId,
          },
        });
        if (!parent) throw new IsolationError();

        let parentMeta: Record<string, unknown> = {};
        if (parent.metadata && typeof parent.metadata === "object") {
          parentMeta = parent.metadata as Record<string, unknown>;
        } else if (typeof parent.metadata === "string") {
          try {
            const parsed = JSON.parse(parent.metadata);
            if (parsed && typeof parsed === "object") parentMeta = parsed;
          } catch {}
        }

        const parentInference = (parentMeta.inference ?? (parent as any).inference) as
          | BotInferenceConfig
          | undefined;
        const isParentFree = parentInference?.mode === "free";

        if (isParentFree) {
          resolvedInference = {
            mode: "free",
            tags: input.inference?.tags ?? parentInference?.tags ?? [],
          };
        }
      }

      const metadata: Record<string, unknown> = {
        ...(input.metadata ?? {}),
      };
      if (resolvedInference !== undefined) {
        metadata.inference = resolvedInference;
      }

      const settings = await prisma.deploymentSettings.findUnique({ where: { id: "default" } });
      const envKind = process.env.SANDBOX_PROVIDER ?? "docker";
      const kind =
        envKind === "docker" && settings?.computerHost === "this-mac" ? "desktop" : envKind;
      const bot = await prisma.$transaction(async (tx) => {
        const teamComputer = await ensureComputerRecord(tx, {
          mode: "team",
          workspaceId: actor.workspaceId,
          userId: actor.userId,
          kind,
        });
        const created = await tx.bot.create({
          data: {
            workspaceId: actor.workspaceId,
            userId: actor.userId,
            name: input.name,
            title: input.title,
            description: input.description,
            instructions: input.instructions,
            notifyOnFinish: input.notifyOnFinish,
            color,
            parentBotId: input.parentBotId ?? null,
            computerId: teamComputer.id,
            spawnKey: input.spawnKey,
            metadata: metadata as any,
          },
        });
        const thread = await tx.thread.create({
          data: {
            workspaceId: actor.workspaceId,
            botId: created.id,
            userId: actor.userId,
          },
        });
        if (input.initialMessage) {
          await createThreadMessageInTransaction(tx, {
            threadId: thread.id,
            ...input.initialMessage,
          });
        }
        if (input.computerMode === "dedicated") {
          const dedicated = await ensureComputerRecord(tx, {
            mode: "dedicated",
            workspaceId: actor.workspaceId,
            userId: actor.userId,
            botId: created.id,
            kind,
          });
          await tx.bot.update({ where: { id: created.id }, data: { computerId: dedicated.id } });
        }
        await tx.browserProfile.create({
          data: {
            workspaceId: actor.workspaceId,
            botId: created.id,
            userId: actor.userId,
          },
        });
        await tx.memoryDocument.create({
          data: {
            workspaceId: actor.workspaceId,
            userId: actor.userId,
            botId: created.id,
            scope: "bot",
            path: "MEMORY.md",
            content: `# ${input.name}\n\n`,
          },
        });
        return tx.bot.findFirstOrThrow({
          where: { id: created.id },
          include: { thread: true, computer: true },
        });
      });
      return mapBot(bot);
    },

    async updateBot(
      actor: Actor,
      input: {
        botId: string;
        name?: string;
        title?: string;
        description?: string;
        instructions?: string;
        notifyOnFinish?: boolean;
        color?: string;
        pinned?: boolean;
        voiceId?: string | null;
        autoSpeak?: boolean;
        metadata?: Record<string, unknown>;
        inference?: BotInferenceConfig;
      },
    ): Promise<Bot> {
      const existing = await this.getBot(actor, input.botId);
      const data: Record<string, unknown> = {};
      if (input.name !== undefined) data.name = input.name;
      if (input.title !== undefined) data.title = input.title;
      if (input.description !== undefined) data.description = input.description;
      if (input.instructions !== undefined) data.instructions = input.instructions;
      if (input.notifyOnFinish !== undefined) data.notifyOnFinish = input.notifyOnFinish;
      if (input.color !== undefined) data.color = input.color;
      if (input.pinned !== undefined) data.pinned = input.pinned;
      if (input.voiceId !== undefined) data.voiceId = input.voiceId;
      if (input.autoSpeak !== undefined) data.autoSpeak = input.autoSpeak;

      if (input.metadata !== undefined || input.inference !== undefined) {
        let currentMeta: Record<string, unknown> = {};
        if (existing.metadata && typeof existing.metadata === "object") {
          currentMeta = existing.metadata as Record<string, unknown>;
        } else if (typeof existing.metadata === "string") {
          try {
            const parsed = JSON.parse(existing.metadata);
            if (parsed && typeof parsed === "object") currentMeta = parsed;
          } catch {}
        }

        const nextMetadata: Record<string, unknown> = {
          ...currentMeta,
          ...(input.metadata ?? {}),
        };
        if (input.inference !== undefined) {
          const cleanModel =
            input.inference.mode === "free"
              ? undefined
              : normalizeOpenRouterModelId(input.inference.model);
          const cleanExecMode =
            input.inference.executionMode === "plan"
              ? "plan"
              : input.inference.executionMode === "act"
                ? "act"
                : undefined;
          nextMetadata.inference = {
            mode: input.inference.mode,
            tags: input.inference.tags ?? [],
            ...(cleanModel ? { model: cleanModel } : {}),
            ...(cleanExecMode ? { executionMode: cleanExecMode } : {}),
          };
        }
        data.metadata = nextMetadata as any;
      }

      await prisma.bot.update({
        where: { id: input.botId },
        data,
      });
      const bots = await this.listBots(actor);
      const bot = bots.find((b) => b.id === input.botId);
      if (!bot) throw new IsolationError();
      return bot;
    },

    async setBotComputer(actor: Actor, botId: string, mode: ComputerMode): Promise<Bot> {
      const bot = await prisma.bot.findFirst({
        where: { id: botId, workspaceId: actor.workspaceId, userId: actor.userId },
        include: { computer: true },
      });
      if (!bot?.computer) throw new IsolationError();
      const computer = await ensureComputerRecord(prisma, {
        mode,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        botId,
        kind: bot.computer.kind,
      });
      const updated = await prisma.bot.update({
        where: { id: botId },
        data: { computerId: computer.id },
        include: { thread: true, computer: true },
      });
      return mapBot(updated);
    },
  };
}
