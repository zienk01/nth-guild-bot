import { eq } from 'drizzle-orm';
import {
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { guilds, type AppDatabase } from '@nth/db';
import { hasRequiredTier, resolveMemberTier, type MemberTier } from '@nth/shared';
import type { BotContext, ComponentHandler } from '../types.js';

export type EphemeralRepliableInteraction =
  | ChatInputCommandInteraction
  | ButtonInteraction
  | StringSelectMenuInteraction
  | ModalSubmitInteraction;

function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const maybeCode = (err as { code?: unknown }).code;
    return {
      name: err.name,
      message: err.message,
      stack: err.stack,
      ...(maybeCode !== undefined ? { code: maybeCode } : {}),
    };
  }
  return { message: String(err) };
}

function extractRoleIds(roles: unknown): string[] {
  if (!roles) {
    return [];
  }
  if (Array.isArray(roles)) {
    return roles.filter((id): id is string => typeof id === 'string');
  }
  if (typeof roles === 'object' && 'cache' in roles) {
    const cache = (roles as { cache?: unknown }).cache;
    if (cache && typeof (cache as { keys?: unknown }).keys === 'function') {
      return [...(cache as { keys(): IterableIterator<string> }).keys()];
    }
  }
  return [];
}

function extractPermissions(permissions: unknown): {
  isAdmin: boolean;
  hasManageGuild: boolean;
} {
  if (!permissions) {
    return { isAdmin: false, hasManageGuild: false };
  }
  if (typeof permissions === 'string' || typeof permissions === 'bigint') {
    const bitfield = new PermissionsBitField(BigInt(permissions));
    return {
      isAdmin: bitfield.has(PermissionFlagsBits.Administrator),
      hasManageGuild: bitfield.has(PermissionFlagsBits.ManageGuild),
    };
  }
  if (typeof permissions === 'object' && 'has' in permissions) {
    const hasFn = (permissions as { has?: unknown }).has;
    if (typeof hasFn === 'function') {
      const fn = hasFn as (perm: bigint) => boolean;
      return {
        isAdmin: Boolean(fn.call(permissions, PermissionFlagsBits.Administrator)),
        hasManageGuild: Boolean(fn.call(permissions, PermissionFlagsBits.ManageGuild)),
      };
    }
  }
  return { isAdmin: false, hasManageGuild: false };
}

async function fetchGuildRoleConfig(
  db: AppDatabase,
  guildId: string,
): Promise<{ guildMasterRoleId: string | null; officerRoleId: string | null } | null> {
  const query = db
    .select({
      guildMasterRoleId: guilds.guildMasterRoleId,
      officerRoleId: guilds.officerRoleId,
    })
    .from(guilds)
    .where(eq(guilds.guildId, guildId));

  const rows =
    typeof (query as { limit?: unknown }).limit === 'function'
      ? await query.limit(1)
      : await query;

  return rows[0] ?? null;
}

/**
 * Send a safe Ephemeral message regardless of whether the interaction has already
 * been deferred or replied.
 */
export async function sendSafeEphemeralReply(
  interaction: EphemeralRepliableInteraction,
  content: string,
): Promise<void> {
  if (interaction.replied) {
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    return;
  }
  if (interaction.deferred) {
    if (interaction.ephemeral) {
      await interaction.editReply({ content });
      return;
    }
    if (interaction.isMessageComponent()) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deleteReply().catch(() => undefined);
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

function formatTierLabel(tier: MemberTier): string {
  switch (tier) {
    case 'GUILD_MASTER':
      return '**Bang Chủ** (hoặc Quản trị viên máy chủ)';
    case 'OFFICER':
      return '**Officer / Leader** trở lên';
    default:
      return '**Thành viên Bang hội**';
  }
}

/**
 * Resolve a member's 3-tier RBAC level against the guild's configured roles
 * and return whether they meet `requiredTier`.
 */
export async function checkInteractionTier(
  interaction: {
    id: string;
    guildId: string | null;
    guild?: { ownerId?: string | null } | null;
    user: { id: string };
    member: Interaction['member'];
  },
  ctx: BotContext,
  requiredTier: MemberTier,
): Promise<{ allowed: boolean; actualTier: MemberTier }> {
  if (requiredTier === 'MEMBER') {
    return { allowed: true, actualTier: 'MEMBER' };
  }

  const guildConfig = interaction.guildId
    ? await fetchGuildRoleConfig(ctx.db, interaction.guildId)
    : null;
  const roleIds = extractRoleIds(interaction.member?.roles);
  const perms = extractPermissions(interaction.member?.permissions);
  const isOwner = Boolean(
    interaction.guild?.ownerId && interaction.guild.ownerId === interaction.user.id,
  );

  const actualTier = resolveMemberTier({
    roleIds,
    isAdmin: perms.isAdmin || isOwner,
    hasManageGuild: perms.hasManageGuild,
    guildMasterRoleId: guildConfig?.guildMasterRoleId,
    officerRoleId: guildConfig?.officerRoleId,
  });

  return {
    allowed: hasRequiredTier(actualTier, requiredTier),
    actualTier,
  };
}

/**
 * Reply with a clear Ephemeral RBAC denial message and log the blocked attempt.
 */
export async function replyRbacDenied(
  interaction: EphemeralRepliableInteraction,
  requiredTier: MemberTier,
  actualTier: MemberTier,
  ctx: BotContext,
  actionName: string,
): Promise<void> {
  ctx.logger.warn(
    {
      correlationId: interaction.id,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      action: actionName,
      actualTier,
      requiredTier,
    },
    'Blocked interaction due to insufficient RBAC tier',
  );
  await sendSafeEphemeralReply(
    interaction,
    `🚫 Bổng Ngoo xin lỗi nha! Thao tác này chỉ dành cho ${formatTierLabel(requiredTier)}.`,
  );
}

function findMatchingHandler<T>(
  customId: string,
  handlers: readonly ComponentHandler<T>[],
): ComponentHandler<T> | undefined {
  let bestMatch: ComponentHandler<T> | undefined;
  for (const handler of handlers) {
    if (customId.startsWith(handler.prefix)) {
      if (!bestMatch || handler.prefix.length > bestMatch.prefix.length) {
        bestMatch = handler;
      }
    }
  }
  return bestMatch;
}

async function runWithRbacAndBoundary<T extends EphemeralRepliableInteraction>(
  interaction: T,
  ctx: BotContext,
  actionName: string,
  minTier: MemberTier,
  execute: () => Promise<void>,
): Promise<void> {
  const startedAt = Date.now();

  if (!interaction.guildId) {
    await sendSafeEphemeralReply(
      interaction,
      '⚠️ Bổng Ngoo chỉ hoạt động trong máy chủ Discord của bang hội thôi nha!',
    );
    return;
  }

  try {
    const { allowed, actualTier } = await checkInteractionTier(interaction, ctx, minTier);
    if (!allowed) {
      await replyRbacDenied(interaction, minTier, actualTier, ctx, actionName);
      return;
    }

    await execute();

    ctx.logger.info(
      {
        correlationId: interaction.id,
        guildId: interaction.guildId,
        userId: interaction.user.id,
        action: actionName,
        durationMs: Date.now() - startedAt,
      },
      'Interaction handled',
    );
  } catch (err) {
    ctx.logger.error(
      {
        correlationId: interaction.id,
        guildId: interaction.guildId,
        userId: interaction.user.id,
        action: actionName,
        durationMs: Date.now() - startedAt,
        err: serializeError(err),
      },
      'Unhandled error while executing interaction',
    );

    try {
      await sendSafeEphemeralReply(
        interaction,
        `❌ Ôi hỏng rồi, Bổng Ngoo gặp sự cố khi xử lý yêu cầu này. Mã tra cứu lỗi: \`${interaction.id}\``,
      );
    } catch (replyErr) {
      ctx.logger.warn(
        {
          correlationId: interaction.id,
          err: serializeError(replyErr),
        },
        'Failed to send fallback ephemeral error reply',
      );
    }
  }
}

/**
 * Route all Discord slash commands, autocomplete, buttons, select menus, and modal submits
 * through 3-tier RBAC checks and an error-isolating logging boundary.
 */
export async function routeInteraction(
  interaction: Interaction,
  ctx: BotContext,
): Promise<void> {
  if (interaction.isAutocomplete()) {
    if (!interaction.guildId) {
      await interaction.respond([]).catch(() => undefined);
      return;
    }
    const command = ctx.commands.get(interaction.commandName);
    if (!command?.autocomplete) {
      await interaction.respond([]).catch(() => undefined);
      return;
    }
    try {
      await command.autocomplete(interaction, ctx);
    } catch (err) {
      ctx.logger.error(
        {
          correlationId: interaction.id,
          guildId: interaction.guildId,
          userId: interaction.user.id,
          action: `autocomplete:${interaction.commandName}`,
          err: serializeError(err),
        },
        'Autocomplete handler failed',
      );
      await interaction.respond([]).catch(() => undefined);
    }
    return;
  }

  if (interaction.isChatInputCommand()) {
    const command = ctx.commands.get(interaction.commandName);
    if (!command) {
      ctx.logger.warn(
        {
          correlationId: interaction.id,
          guildId: interaction.guildId,
          commandName: interaction.commandName,
        },
        'Received unknown slash command',
      );
      await sendSafeEphemeralReply(
        interaction,
        `⚠️ Lệnh \`/${interaction.commandName}\` chưa được kích hoạt hoặc đang bảo trì.`,
      ).catch(() => undefined);
      return;
    }

    await runWithRbacAndBoundary(
      interaction,
      ctx,
      `cmd:${interaction.commandName}`,
      command.minTier,
      () => command.execute(interaction, ctx),
    );
    return;
  }

  if (interaction.isButton()) {
    const handler = findMatchingHandler(interaction.customId, ctx.buttonHandlers);
    if (!handler) {
      ctx.logger.warn(
        {
          correlationId: interaction.id,
          guildId: interaction.guildId,
          customId: interaction.customId,
        },
        'No button handler registered for customId',
      );
      await sendSafeEphemeralReply(
        interaction,
        '⚠️ Nút bấm này chưa được hỗ trợ hoặc đã hết hạn.',
      ).catch(() => undefined);
      return;
    }

    await runWithRbacAndBoundary(
      interaction,
      ctx,
      `btn:${handler.prefix}`,
      handler.minTier,
      () => handler.execute(interaction, ctx),
    );
    return;
  }

  if (interaction.isStringSelectMenu()) {
    const handler = findMatchingHandler(interaction.customId, ctx.selectHandlers);
    if (!handler) {
      ctx.logger.warn(
        {
          correlationId: interaction.id,
          guildId: interaction.guildId,
          customId: interaction.customId,
        },
        'No select menu handler registered for customId',
      );
      await sendSafeEphemeralReply(
        interaction,
        '⚠️ Menu chọn này chưa được hỗ trợ hoặc đã hết hạn.',
      ).catch(() => undefined);
      return;
    }

    await runWithRbacAndBoundary(
      interaction,
      ctx,
      `select:${handler.prefix}`,
      handler.minTier,
      () => handler.execute(interaction, ctx),
    );
    return;
  }

  if (interaction.isModalSubmit()) {
    const handler = findMatchingHandler(interaction.customId, ctx.modalHandlers);
    if (!handler) {
      ctx.logger.warn(
        {
          correlationId: interaction.id,
          guildId: interaction.guildId,
          customId: interaction.customId,
        },
        'No modal handler registered for customId',
      );
      await sendSafeEphemeralReply(
        interaction,
        '⚠️ Biểu mẫu này chưa được hỗ trợ hoặc đã hết hạn.',
      ).catch(() => undefined);
      return;
    }

    await runWithRbacAndBoundary(
      interaction,
      ctx,
      `modal:${handler.prefix}`,
      handler.minTier,
      () => handler.execute(interaction, ctx),
    );
  }
}
