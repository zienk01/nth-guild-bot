import { Cron } from 'croner';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Client } from 'discord.js';
import {
  eventSignups,
  events,
  gameClasses,
  guilds,
  type AppDatabase,
  type EventRow,
  type EventStatus,
} from '@nth/db';
import type { BotContext } from '../types.js';
import {
  buildSignupActionRow,
  createGuildEvent,
  extractMentionedUserIds,
  formatDiscordMessageLink,
  packReminderSections,
  renderEventRosterEmbeds,
} from './roster.service.js';

export const SCHEDULER_TIMEZONE = 'Asia/Ho_Chi_Minh';

type DbExecutor = AppDatabase | Parameters<Parameters<AppDatabase['transaction']>[0]>[0];

export interface ReminderCandidate {
  id: string;
  status: EventStatus | string;
  startAt: Date | string;
  remindBeforeMins: number;
  reminderSent: boolean;
}

interface SendableChannelLike {
  id: string;
  send: (payload: Record<string, unknown>) => Promise<{ id: string; channelId?: string }>;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function asSendableChannel(channel: unknown): SendableChannelLike | null {
  if (!channel || typeof channel !== 'object') {
    return null;
  }
  const maybe = channel as { id?: unknown; send?: unknown };
  if (typeof maybe.id === 'string' && typeof maybe.send === 'function') {
    return maybe as SendableChannelLike;
  }
  return null;
}

async function fetchGuildDefaultChannelId(
  db: DbExecutor,
  guildId: string,
): Promise<string | null> {
  const query = db.select().from(guilds).where(eq(guilds.guildId, guildId));
  const rows =
    typeof (query as { limit?: unknown }).limit === 'function'
      ? await query.limit(1)
      : await query;
  return rows[0]?.defaultEventChannelId ?? null;
}

async function fetchSendableChannel(
  client: Pick<Client, 'channels'>,
  channelId: string | null | undefined,
): Promise<SendableChannelLike | null> {
  if (!channelId) {
    return null;
  }
  try {
    const channel = await client.channels.fetch(channelId);
    return asSendableChannel(channel);
  } catch {
    return null;
  }
}

/**
 * Select `OPEN` events that have not yet sent a reminder and are inside their `remindBeforeMins` window.
 */
export function findEventsDueForReminder<T extends ReminderCandidate>(
  openEvents: readonly T[],
  now: Date = new Date(),
): T[] {
  const nowMs = now.getTime();
  return openEvents.filter((evt) => {
    if (evt.status !== 'OPEN' || evt.reminderSent !== false) {
      return false;
    }
    const startMs = toDate(evt.startAt).getTime();
    const diffMs = startMs - nowMs;
    if (diffMs <= 0) {
      return false;
    }
    const windowMs = Math.max(0, evt.remindBeforeMins) * 60_000;
    return diffMs <= windowMs;
  });
}

/**
 * Compute the next trigger `Date` for a cron expression in `Asia/Ho_Chi_Minh` after `afterDate`.
 */
export function computeNextOccurrence(
  recurrenceCron: string,
  afterDate: Date,
  timezone: string = SCHEDULER_TIMEZONE,
): Date | null {
  const trimmed = recurrenceCron.trim();
  if (!trimmed) {
    return null;
  }
  const job = new Cron(trimmed, { timezone, paused: true });
  try {
    return job.nextRun(afterDate);
  } finally {
    job.stop();
  }
}

async function dispatchEventReminder(
  ctx: BotContext,
  client: Pick<Client, 'channels'>,
  event: EventRow,
): Promise<boolean> {
  const claimed = await ctx.db
    .update(events)
    .set({ reminderSent: true })
    .where(
      and(
        eq(events.id, event.id),
        eq(events.status, 'OPEN'),
        eq(events.reminderSent, false),
      ),
    )
    .returning();

  if (claimed.length === 0) {
    return false;
  }

  const fallbackChannelId = event.channelId
    ? event.channelId
    : await fetchGuildDefaultChannelId(ctx.db, event.guildId);
  const channel = await fetchSendableChannel(client, fallbackChannelId);
  if (!channel) {
    ctx.logger.warn(
      { guildId: event.guildId, eventId: event.id, channelId: fallbackChannelId },
      'Skipped scheduled event reminder: target channel unavailable',
    );
    return false;
  }

  const signups = await ctx.db
    .select()
    .from(eventSignups)
    .where(eq(eventSignups.eventId, event.id));

  const signedUpUserIds = signups
    .filter((s) => s.status !== 'ABSENT')
    .map((s) => s.discordUserId);
  const allowedUserSet = new Set(signedUpUserIds);

  const unix = Math.floor(toDate(event.startAt).getTime() / 1000);
  const msgLink =
    event.channelId && event.messageId
      ? `\n📍 Bảng điểm danh: ${formatDiscordMessageLink(event.guildId, event.channelId, event.messageId)}`
      : '';
  const voiceHint =
    event.voiceChannelIds.length > 0
      ? `\n🔊 Kênh Voice: ${event.voiceChannelIds.map((id) => `<#${id}>`).join(' ')}`
      : '';
  const header = [
    `🔔 **NHẮC LỊCH TỰ ĐỘNG: ${event.title}**`,
    `⏰ Bắt đầu: <t:${unix}:F> (<t:${unix}:R>)${voiceHint}${msgLink}`,
  ].join('\n');

  if (signedUpUserIds.length === 0) {
    await channel.send({
      content: `${header}\n📣 Trận sắp diễn ra! Mọi người bấm nút điểm danh trên bảng sự kiện nha.`,
      allowedMentions: { parse: [] },
    });
    return true;
  }

  const chunks = packReminderSections(header, [
    {
      heading: `✅ **Anh em đã điểm danh (${signedUpUserIds.length}):**`,
      mentions: signedUpUserIds.map((id) => `<@${id}>`),
    },
  ]);

  for (const content of chunks) {
    const chunkUsers = extractMentionedUserIds(content).filter((id) => allowedUserSet.has(id));
    await channel.send({
      content,
      allowedMentions: { parse: [], users: chunkUsers },
    });
  }

  return true;
}

async function spawnNextRecurringOccurrence(
  ctx: BotContext,
  client: Pick<Client, 'channels'>,
  event: EventRow,
  now: Date,
): Promise<boolean> {
  const cronExpr = event.recurrenceCron?.trim();
  if (!cronExpr) {
    return false;
  }

  const anchorDate = new Date(Math.max(toDate(event.startAt).getTime(), now.getTime()));
  let nextStartAt: Date | null = null;
  try {
    nextStartAt = computeNextOccurrence(cronExpr, anchorDate, SCHEDULER_TIMEZONE);
  } catch (err) {
    ctx.logger.warn(
      {
        guildId: event.guildId,
        eventId: event.id,
        recurrenceCron: cronExpr,
        err: err instanceof Error ? err.message : String(err),
      },
      'Invalid recurrence_cron expression skipped by scheduler',
    );
    return false;
  }

  if (!nextStartAt || nextStartAt.getTime() <= now.getTime()) {
    return false;
  }

  const spawnedResult = await ctx.db.transaction(async (tx) => {
    const claimed = await tx
      .update(events)
      .set({ recurrenceCron: null })
      .where(
        and(
          eq(events.id, event.id),
          isNotNull(events.recurrenceCron),
          eq(events.recurrenceCron, event.recurrenceCron!),
        ),
      )
      .returning();

    const claimedRow = claimed[0];
    if (!claimedRow || claimedRow.status === 'CANCELLED') {
      return null;
    }

    const guildEvents = await tx
      .select()
      .from(events)
      .where(eq(events.guildId, event.guildId));
    const duplicateExists = guildEvents.some(
      (existing) =>
        existing.status !== 'CANCELLED' &&
        existing.title === event.title &&
        toDate(existing.startAt).getTime() === nextStartAt.getTime(),
    );
    if (duplicateExists) {
      return null;
    }

    const targetChannelId =
      event.channelId ?? (await fetchGuildDefaultChannelId(tx, event.guildId));

    const nextEvent = await createGuildEvent(tx, {
      guildId: event.guildId,
      eventType: event.eventType,
      title: event.title,
      description: event.description,
      opponentName: event.opponentName,
      startAt: nextStartAt,
      maxPlayers: event.maxPlayers,
      partySize: event.partySize,
      channelId: targetChannelId,
      voiceChannelIds: event.voiceChannelIds,
      voiceCategoryId: event.voiceCategoryId,
      recurrenceCron: cronExpr,
      remindBeforeMins: event.remindBeforeMins,
      createdBy: event.createdBy,
    });

    return { nextEvent, targetChannelId };
  });

  if (!spawnedResult) {
    return false;
  }

  const { nextEvent, targetChannelId } = spawnedResult;

  const channel = await fetchSendableChannel(client, targetChannelId);
  if (channel) {
    try {
      const classes = await ctx.db
        .select()
        .from(gameClasses)
        .where(eq(gameClasses.guildId, event.guildId));
      const activeClasses = classes
        .filter((c) => c.isActive)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.nameVi.localeCompare(b.nameVi));

      const embeds = renderEventRosterEmbeds({
        event: nextEvent,
        signups: [],
        classes: activeClasses,
      });
      const row = buildSignupActionRow(nextEvent.id, false);
      const sentMsg = await channel.send({
        embeds,
        components: [row],
      });

      await ctx.db
        .update(events)
        .set({
          channelId: sentMsg.channelId ?? channel.id,
          messageId: sentMsg.id,
        })
        .where(eq(events.id, nextEvent.id));
    } catch (err) {
      ctx.logger.warn(
        {
          guildId: event.guildId,
          eventId: nextEvent.id,
          channelId: channel.id,
          err: err instanceof Error ? err.message : String(err),
        },
        'Spawned recurring event but failed to post roster message',
      );
    }
  }

  ctx.sheetsSync?.schedule(event.guildId, nextEvent.id);
  return true;
}

/**
 * Execute one scheduler sweep: send due event reminders and spawn next occurrences
 * for past recurring events.
 */
export async function runSchedulerTick(
  ctx: BotContext,
  client: Pick<Client, 'channels'>,
  now: Date = new Date(),
): Promise<{ remindersSent: number; recurringSpawned: number }> {
  let remindersSent = 0;
  let recurringSpawned = 0;

  const openUnreminded = await ctx.db
    .select()
    .from(events)
    .where(and(eq(events.status, 'OPEN'), eq(events.reminderSent, false)));

  const dueEvents = findEventsDueForReminder(openUnreminded, now);
  for (const evt of dueEvents) {
    try {
      const sent = await dispatchEventReminder(ctx, client, evt);
      if (sent) {
        remindersSent += 1;
      }
    } catch (err) {
      ctx.logger.warn(
        {
          guildId: evt.guildId,
          eventId: evt.id,
          err: err instanceof Error ? err.message : String(err),
        },
        'Failed to dispatch scheduled event reminder',
      );
    }
  }

  const recurringRows = await ctx.db
    .select()
    .from(events)
    .where(isNotNull(events.recurrenceCron));

  const dueRecurring = recurringRows.filter(
    (evt) =>
      evt.status !== 'CANCELLED' &&
      Boolean(evt.recurrenceCron?.trim()) &&
      toDate(evt.startAt).getTime() <= now.getTime(),
  );

  for (const evt of dueRecurring) {
    try {
      const spawned = await spawnNextRecurringOccurrence(ctx, client, evt, now);
      if (spawned) {
        recurringSpawned += 1;
      }
    } catch (err) {
      ctx.logger.warn(
        {
          guildId: evt.guildId,
          eventId: evt.id,
          err: err instanceof Error ? err.message : String(err),
        },
        'Failed to spawn next recurring event occurrence',
      );
    }
  }

  return { remindersSent, recurringSpawned };
}

/**
 * Options for configuring `startScheduler` (primarily for deterministic testing).
 */
export interface StartSchedulerOptions {
  timezone?: string;
  pattern?: string;
  runTick?: typeof runSchedulerTick;
}

/**
 * Start the 1-minute `croner` scheduler locked to `Asia/Ho_Chi_Minh` (`UTC+7`) with a concurrency mutex.
 */
export function startScheduler(
  ctx: BotContext,
  client: Client,
  options: StartSchedulerOptions = {},
): { stop: () => void } {
  let isRunning = false;
  let stopped = false;
  const runTick = options.runTick ?? runSchedulerTick;
  const timezone = options.timezone ?? SCHEDULER_TIMEZONE;
  const pattern = options.pattern ?? '* * * * *';

  const tick = async (): Promise<void> => {
    if (stopped || isRunning) {
      return;
    }
    const maybeReadyClient = client as { isReady?: () => boolean };
    if (typeof maybeReadyClient.isReady === 'function' && !maybeReadyClient.isReady()) {
      return;
    }

    isRunning = true;
    try {
      await runTick(ctx, client, new Date());
    } catch (err) {
      ctx.logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        'Unhandled error in Asia/Ho_Chi_Minh scheduler tick',
      );
    } finally {
      isRunning = false;
    }
  };

  const job = new Cron(
    pattern,
    { timezone, unref: true },
    () => {
      void tick();
    },
  );

  return {
    stop: () => {
      stopped = true;
      job.stop();
    },
  };
}
