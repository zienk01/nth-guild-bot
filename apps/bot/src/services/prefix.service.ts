import { eq } from 'drizzle-orm';
import { PermissionsBitField, type ChatInputCommandInteraction } from 'discord.js';
import { guilds, seedGuildDefaults, type AppDatabase } from '@nth/db';
import { DEFAULT_COMMAND_PREFIX, validateCommandPrefix } from '@nth/shared';
import { fetchGuildRow } from '../commands/helpers.js';

const DEFAULT_CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 5_000;

/** Slash commands can work in a server even when the bot itself hasn't joined. */
export function prefixChannelNotice(interaction: ChatInputCommandInteraction): string | undefined {
  if (!interaction.guildId) return;
  if (!interaction.guild) {
    const permissions = new PermissionsBitField([
      'ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'ReadMessageHistory',
      'EmbedLinks', 'AttachFiles',
    ]);
    const params = new URLSearchParams({
      client_id: interaction.applicationId,
      guild_id: interaction.guildId,
      integration_type: '0',
      scope: 'bot applications.commands',
      permissions: permissions.bitfield.toString(),
    });
    return `⚠️ Bổng Ngoo chưa thấy máy chủ này nên chưa nhận được lệnh trong chat. Nhờ quản trị viên [thêm bot vào máy chủ](https://discord.com/oauth2/authorize?${params}).`;
  }

  const missing = interaction.appPermissions?.missing([
    'ViewChannel', interaction.channel?.isThread() ? 'SendMessagesInThreads' : 'SendMessages',
    'ReadMessageHistory', 'EmbedLinks',
  ]);
  if (missing?.length) {
    return `⚠️ Để trả lời lệnh prefix trong kênh này, Bổng Ngoo còn thiếu quyền \`${missing.join(', ')}\`.`;
  }
}

interface CacheEntry {
  prefix: string;
  expiresAt: number;
}

/**
 * Bounded 60s TTL cache for per-guild text command prefixes (defaults to `boo`).
 */
export class PrefixCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly ttlMs: number;

  constructor(ttlMs: number = DEFAULT_CACHE_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  async get(db: AppDatabase, guildId: string, nowMs: number = Date.now()): Promise<string> {
    const cached = this.entries.get(guildId);
    if (cached && cached.expiresAt > nowMs) {
      return cached.prefix;
    }

    const row = await fetchGuildRow(db, guildId);
    const prefix = row?.commandPrefix?.trim() || DEFAULT_COMMAND_PREFIX;
    this.set(guildId, prefix, nowMs);
    return prefix;
  }

  set(guildId: string, prefix: string, nowMs: number = Date.now()): void {
    if (this.entries.size >= MAX_CACHE_ENTRIES && !this.entries.has(guildId)) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(guildId, {
      prefix: prefix.trim() || DEFAULT_COMMAND_PREFIX,
      expiresAt: nowMs + this.ttlMs,
    });
  }

  invalidate(guildId: string): void {
    this.entries.delete(guildId);
  }

  clear(): void {
    this.entries.clear();
  }
}

export type UpdatePrefixResult =
  | { ok: true; previousPrefix: string; prefix: string }
  | { ok: false; error: string };

/**
 * Validate, persist, and cache-update a guild's text command prefix.
 */
export async function updateGuildCommandPrefix(
  db: AppDatabase,
  guildId: string,
  guildName: string,
  rawPrefix: string,
  cache?: PrefixCache,
): Promise<UpdatePrefixResult> {
  const validated = validateCommandPrefix(rawPrefix);
  if (!validated.ok) {
    return validated;
  }

  const existing = await fetchGuildRow(db, guildId);
  const previousPrefix = existing?.commandPrefix?.trim() || DEFAULT_COMMAND_PREFIX;

  if (!existing) {
    await seedGuildDefaults(db, guildId, guildName);
  }

  await db
    .update(guilds)
    .set({ commandPrefix: validated.value })
    .where(eq(guilds.guildId, guildId));

  cache?.set(guildId, validated.value);

  return {
    ok: true,
    previousPrefix,
    prefix: validated.value,
  };
}
