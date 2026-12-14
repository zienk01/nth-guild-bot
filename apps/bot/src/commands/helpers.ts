import { and, asc, eq } from 'drizzle-orm';
import type { ApplicationEmojiManager, AutocompleteInteraction, EmbedBuilder } from 'discord.js';
import {
  events,
  gameClasses,
  guilds,
  type AppDatabase,
  type GameClassRow,
  type GuildRow,
} from '@nth/db';
import type { AppEmojiManagerLike } from '../services/emoji-sync.service.js';

export const ROLE_BADGES = {
  TANK: '🛡️ Đỡ đòn',
  MELEE_DPS: '⚔️ Cận chiến',
  RANGED_DPS: '🏹 Tầm xa',
  ASSASSIN: '🗡️ Sát thủ',
  HEALER: '🌿 Trị liệu',
  FLEX: '🪭 Linh hoạt',
} satisfies Record<GameClassRow['roleGroup'], string>;

export const BONG_NGOO_ACCENT_COLOR = 0xec4899;
export const MAX_MESSAGE_EMBED_CHARS = 5850;

/**
 * Group embeds into Discord message batches respecting the 10-embed and 6,000-character limits.
 */
export function batchEmbedsForMessages(
  embeds: readonly EmbedBuilder[],
  maxMessageChars: number = MAX_MESSAGE_EMBED_CHARS,
): EmbedBuilder[][] {
  const batches: EmbedBuilder[][] = [];
  let currentBatch: EmbedBuilder[] = [];
  let currentChars = 0;

  for (const embed of embeds) {
    const jsonChars = JSON.stringify(embed.toJSON()).length;
    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= 10 || currentChars + jsonChars > maxMessageChars)
    ) {
      batches.push(currentBatch);
      currentBatch = [];
      currentChars = 0;
    }
    currentBatch.push(embed);
    currentChars += jsonChars;
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  return batches;
}

/**
 * Wrap discord.js ApplicationEmojiManager into the structural AppEmojiManagerLike interface.
 */
export function toAppEmojiManager(emojis: ApplicationEmojiManager): AppEmojiManagerLike {
  return {
    fetch: () => emojis.fetch(),
    create: (options) => emojis.create(options),
    delete: (id) => emojis.delete(id),
  };
}

/**
 * Parse a #RRGGBB hex string into a numeric Embed color with a safe fallback.
 */
export function parseHexColor(
  hex: string | null | undefined,
  fallback: number = BONG_NGOO_ACCENT_COLOR,
): number {
  if (!hex) {
    return fallback;
  }
  const match = hex.trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!match?.[1]) {
    return fallback;
  }
  return Number.parseInt(match[1], 16);
}

/**
 * Fetch the guild configuration row, or null when the guild has not run /setup yet.
 */
export async function fetchGuildRow(
  db: AppDatabase,
  guildId: string,
): Promise<GuildRow | null> {
  const query = db.select().from(guilds).where(eq(guilds.guildId, guildId));
  const rows =
    typeof (query as { limit?: unknown }).limit === 'function'
      ? await query.limit(1)
      : await query;
  return rows[0] ?? null;
}

/**
 * Fetch guild classes ordered by sortOrder and Vietnamese name.
 */
export async function fetchGuildClasses(
  db: AppDatabase,
  guildId: string,
  activeOnly: boolean,
): Promise<GameClassRow[]> {
  const condition = activeOnly
    ? and(eq(gameClasses.guildId, guildId), eq(gameClasses.isActive, true))
    : eq(gameClasses.guildId, guildId);

  const query = db.select().from(gameClasses).where(condition);
  return typeof (query as { orderBy?: unknown }).orderBy === 'function'
    ? await query.orderBy(asc(gameClasses.sortOrder), asc(gameClasses.nameVi))
    : await query;
}

/**
 * Find a class in a list by case-insensitive code or Vietnamese display name.
 */
export function matchGuildClass(
  classes: readonly GameClassRow[],
  rawInput: string,
): GameClassRow | undefined {
  const normalized = rawInput.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  return (
    classes.find((cls) => cls.code.toLowerCase() === normalized) ??
    classes.find((cls) => cls.nameVi.trim().toLowerCase() === normalized)
  );
}

/**
 * Respond to an autocomplete interaction with up to 25 matching guild classes.
 */
export async function respondClassAutocomplete(
  interaction: AutocompleteInteraction,
  db: AppDatabase,
  activeOnly: boolean,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.respond([]);
    return;
  }

  const focused = interaction.options.getFocused(true);
  const queryText = String(focused.value ?? '').trim().toLowerCase();
  const classes = await fetchGuildClasses(db, interaction.guildId, activeOnly);

  const filtered = classes.filter((cls) => {
    if (!queryText) {
      return true;
    }
    return (
      cls.code.toLowerCase().includes(queryText) ||
      cls.nameVi.toLowerCase().includes(queryText) ||
      cls.roleGroup.toLowerCase().includes(queryText)
    );
  });

  await interaction.respond(
    filtered.slice(0, 25).map((cls) => ({
      name: `${cls.nameVi} (${cls.code}) — ${cls.roleGroup}`.slice(0, 100),
      value: cls.code,
    })),
  );
}

/**
 * Respond to an autocomplete interaction with up to 25 non-cancelled guild events.
 */
export async function respondEventAutocomplete(
  interaction: AutocompleteInteraction,
  db: AppDatabase,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.respond([]);
    return;
  }

  const focused = interaction.options.getFocused(true);
  const queryText = String(focused.value ?? '').trim().toLowerCase();

  const query = db
    .select()
    .from(events)
    .where(eq(events.guildId, interaction.guildId));
  const allEvents =
    typeof (query as { orderBy?: unknown }).orderBy === 'function'
      ? await query.orderBy(asc(events.startAt))
      : await query;

  const filtered = allEvents.filter((evt) => {
    if (evt.status === 'CANCELLED') return false;
    if (!queryText) return true;
    return (
      evt.title.toLowerCase().includes(queryText) ||
      evt.id.toLowerCase().includes(queryText) ||
      (evt.opponentName?.toLowerCase().includes(queryText) ?? false)
    );
  });

  await interaction.respond(
    filtered.slice(0, 25).map((evt) => ({
      name: `[${evt.status}] ${evt.title} (${evt.id.slice(0, 8)})`.slice(0, 100),
      value: evt.id,
    })),
  );
}
