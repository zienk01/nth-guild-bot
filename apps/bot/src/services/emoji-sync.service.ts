import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { and, eq } from 'drizzle-orm';
import sharp, { type PngOptions } from 'sharp';
import { gameClasses, type AppDatabase } from '@nth/db';
import { createLogger } from '@nth/shared';
import type { BotLogger } from '../types.js';

const EMOJI_DIMENSION = 128;
const MAX_EMOJI_BYTES = 256 * 1024;
const MAX_EMOJI_NAME_LENGTH = 32;
const TRANSPARENT_RGBA = { r: 0, g: 0, b: 0, alpha: 0 } as const;
const QUANTIZED_QUALITIES = [90, 75, 60, 45] as const;

function resolveEmojiSyncLogger(logger?: BotLogger): BotLogger {
  if (logger) {
    return typeof logger.child === 'function' ? logger.child({ module: 'emoji-sync' }) : logger;
  }
  const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  return createLogger('emoji-sync', { writeToFile: !isTestEnv });
}

/**
 * Minimal structural representation of a Discord ApplicationEmoji.
 */
export interface AppEmojiLike {
  id: string;
  name: string | null;
  imageURL: () => string;
}

/**
 * Minimal structural subset of discord.js `ClientApplication['emojis']`
 * (`ApplicationEmojiManager`) used for syncing and replacing class logos.
 */
export interface AppEmojiManagerLike {
  fetch: () => Promise<ReadonlyMap<string, AppEmojiLike>>;
  create: (options: { attachment: Buffer; name: string }) => Promise<AppEmojiLike>;
  delete: (id: string) => Promise<unknown>;
}

/**
 * Summary counts returned by `syncDefaultApplicationEmojis`.
 */
export interface SyncDefaultEmojisResult {
  created: number;
  reused: number;
  skipped: number;
}

/**
 * Metadata persisted to `game_classes` after uploading or replacing a class logo.
 */
export interface ReplacedClassLogoResult {
  appEmojiId: string;
  emojiMarkup: string;
  logoUrl: string;
}

function sanitizeEmojiSegment(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Build a Discord-compliant Application Emoji name (`^[a-z0-9_]{2,32}$`).
 *
 * - Default shared name: `nth_<code_>`
 * - Guild-custom override name (when `guildId` is provided): `nth_<code_>_<guildId.slice(-6)>`
 *   truncated to at most 32 characters while preserving the guild suffix so custom logos
 *   never overwrite or collide with the shared default emoji.
 */
export function buildAppEmojiName(classCode: string, guildId?: string): string {
  const normalizedCode = sanitizeEmojiSegment(classCode);
  if (normalizedCode.length === 0) {
    throw new Error(`Invalid classCode "${classCode}" for Discord application emoji name`);
  }

  const trimmedGuild = guildId?.trim();
  if (trimmedGuild) {
    const guildSegment = sanitizeEmojiSegment(trimmedGuild).slice(-6);
    if (guildSegment.length > 0) {
      const suffix = `_${guildSegment}`;
      const maxPrefixLength = MAX_EMOJI_NAME_LENGTH - suffix.length;
      const prefix = `nth_${normalizedCode}`.slice(0, maxPrefixLength).replace(/_+$/g, '');
      return `${prefix}${suffix}`;
    }
  }

  return `nth_${normalizedCode}`.slice(0, MAX_EMOJI_NAME_LENGTH);
}

async function renderNormalizedPng(
  input: Buffer,
  options: PngOptions,
): Promise<Buffer> {
  return sharp(input)
    .rotate()
    .resize(EMOJI_DIMENSION, EMOJI_DIMENSION, {
      fit: 'contain',
      background: TRANSPARENT_RGBA,
    })
    .png(options)
    .toBuffer();
}

/**
 * Normalize an arbitrary uploaded image buffer into a 128x128 transparent-padded PNG
 * strictly smaller than Discord's 256 KB Application Emoji size limit.
 */
export async function normalizeLogoImage(input: Buffer): Promise<Buffer> {
  if (!Buffer.isBuffer(input) || input.byteLength === 0) {
    throw new Error('Logo image buffer must be a non-empty Buffer');
  }

  const standardPng = await renderNormalizedPng(input, { compressionLevel: 9 });
  if (standardPng.byteLength < MAX_EMOJI_BYTES) {
    return standardPng;
  }

  for (const quality of QUANTIZED_QUALITIES) {
    const quantizedPng = await renderNormalizedPng(input, {
      compressionLevel: 9,
      palette: true,
      quality,
      effort: 10,
    });
    if (quantizedPng.byteLength < MAX_EMOJI_BYTES) {
      return quantizedPng;
    }
  }

  throw new Error(
    `Normalized logo PNG exceeds Discord 256 KB limit (${standardPng.byteLength} bytes)`,
  );
}

function toEmojiMetadata(emoji: AppEmojiLike, fallbackName: string): ReplacedClassLogoResult {
  const resolvedName = emoji.name && emoji.name.trim().length > 0 ? emoji.name : fallbackName;
  return {
    appEmojiId: emoji.id,
    emojiMarkup: `<:${resolvedName}:${emoji.id}>`,
    logoUrl: emoji.imageURL(),
  };
}

async function updateClassEmojiColumns(
  db: AppDatabase,
  guildId: string,
  classCode: string,
  meta: ReplacedClassLogoResult,
): Promise<void> {
  await db
    .update(gameClasses)
    .set({
      appEmojiId: meta.appEmojiId,
      emojiMarkup: meta.emojiMarkup,
      logoUrl: meta.logoUrl,
    })
    .where(and(eq(gameClasses.guildId, guildId), eq(gameClasses.code, classCode)));
}

function isErrnoCode(err: unknown, code: string): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === code
  );
}

async function readClassIconFile(iconsDir: string, classCode: string): Promise<Buffer | null> {
  if (classCode.includes('/') || classCode.includes('\\') || classCode.includes('..')) {
    return null;
  }

  const baseDir = resolve(iconsDir);
  const iconPath = resolve(baseDir, `${classCode}.png`);
  if (!iconPath.startsWith(`${baseDir}${sep}`)) {
    return null;
  }

  try {
    return await readFile(iconPath);
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT')) {
      return null;
    }
    throw err;
  }
}

/**
 * Idempotently ensure every active `game_classes` row for a guild without a custom
 * `appEmojiId` is linked to its shared `nth_<code_>` Discord Application Emoji.
 */
export async function syncDefaultApplicationEmojis(
  appEmojis: AppEmojiManagerLike,
  db: AppDatabase,
  guildId: string,
  iconsDir: string,
  logger?: BotLogger,
): Promise<SyncDefaultEmojisResult> {
  const log = resolveEmojiSyncLogger(logger);
  const existingEmojis = await appEmojis.fetch();
  const emojiByName = new Map<string, AppEmojiLike>();
  for (const emoji of existingEmojis.values()) {
    if (emoji.name) {
      emojiByName.set(emoji.name, emoji);
    }
  }

  const activeClasses = await db
    .select()
    .from(gameClasses)
    .where(and(eq(gameClasses.guildId, guildId), eq(gameClasses.isActive, true)));

  let created = 0;
  let reused = 0;
  let skipped = 0;

  for (const cls of activeClasses) {
    if (cls.isActive === false || (cls.guildId && cls.guildId !== guildId)) {
      continue;
    }

    if (cls.appEmojiId && cls.appEmojiId.trim().length > 0) {
      skipped += 1;
      continue;
    }

    const emojiName = buildAppEmojiName(cls.code);
    const existing = emojiByName.get(emojiName);
    if (existing) {
      const meta = toEmojiMetadata(existing, emojiName);
      await updateClassEmojiColumns(db, guildId, cls.code, meta);
      reused += 1;
      continue;
    }

    const rawIcon = await readClassIconFile(iconsDir, cls.code);
    if (!rawIcon) {
      log.warn(
        { guildId, classCode: cls.code, iconsDir },
        'Default class icon PNG not found; skipping application emoji creation',
      );
      skipped += 1;
      continue;
    }

    const normalized = await normalizeLogoImage(rawIcon);
    const uploaded = await appEmojis.create({ attachment: normalized, name: emojiName });
    emojiByName.set(uploaded.name ?? emojiName, uploaded);

    const meta = toEmojiMetadata(uploaded, emojiName);
    await updateClassEmojiColumns(db, guildId, cls.code, meta);
    created += 1;
  }

  log.info({ guildId, created, reused, skipped }, 'Synced default Discord application emojis');
  return { created, reused, skipped };
}

/**
 * Upload a guild-scoped custom logo emoji for a class, deleting any previous
 * guild-scoped emoji while never deleting the shared `nth_<code_>` default emoji.
 */
export async function replaceClassLogo(
  appEmojis: AppEmojiManagerLike,
  db: AppDatabase,
  guildId: string,
  classCode: string,
  imageBuffer: Buffer,
  logger?: BotLogger,
): Promise<ReplacedClassLogoResult> {
  const log = resolveEmojiSyncLogger(logger);
  const trimmedGuildId = guildId.trim();
  if (!trimmedGuildId) {
    throw new Error('guildId is required to replace a class logo');
  }

  const matchedRows = await db
    .select()
    .from(gameClasses)
    .where(and(eq(gameClasses.guildId, trimmedGuildId), eq(gameClasses.code, classCode)));

  const existingClass = matchedRows.find(
    (row) => row.code === classCode && (!row.guildId || row.guildId === trimmedGuildId),
  );
  if (!existingClass) {
    throw new Error(`Class "${classCode}" not found for guild "${trimmedGuildId}"`);
  }

  const normalized = await normalizeLogoImage(imageBuffer);
  const sharedDefaultName = buildAppEmojiName(classCode);
  const guildScopedName = buildAppEmojiName(classCode, trimmedGuildId);

  const existingEmojis = await appEmojis.fetch();
  const idsToDelete = new Set<string>();

  for (const emoji of existingEmojis.values()) {
    if (emoji.name === guildScopedName && emoji.name !== sharedDefaultName) {
      idsToDelete.add(emoji.id);
    }
  }

  if (existingClass.appEmojiId) {
    const prevEmoji = existingEmojis.get(existingClass.appEmojiId);
    if (prevEmoji && prevEmoji.name !== sharedDefaultName) {
      idsToDelete.add(prevEmoji.id);
    }
  }

  for (const id of idsToDelete) {
    await appEmojis.delete(id);
  }

  const uploaded = await appEmojis.create({
    attachment: normalized,
    name: guildScopedName,
  });
  const meta = toEmojiMetadata(uploaded, guildScopedName);
  await updateClassEmojiColumns(db, trimmedGuildId, classCode, meta);

  log.info(
    {
      guildId: trimmedGuildId,
      classCode,
      appEmojiId: meta.appEmojiId,
      deletedPreviousCount: idsToDelete.size,
    },
    'Replaced guild-scoped class logo application emoji',
  );

  return meta;
}
