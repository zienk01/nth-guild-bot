import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_NTH_CLASSES, gameClasses, type GameClassRow } from '@nth/db';
import {
  buildAppEmojiName,
  normalizeLogoImage,
  replaceClassLogo,
  syncDefaultApplicationEmojis,
  type AppEmojiLike,
  type AppEmojiManagerLike,
} from '../src/services/emoji-sync.service.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '../../..');
const ICONS_DIR = resolve(REPO_ROOT, 'assets/class-icons');
const BOT_AVATAR_PATH = resolve(REPO_ROOT, 'assets/bot-avatar-bong-ngoo.png');
const MAX_EMOJI_BYTES = 256 * 1024;

function makeClassRow(overrides: Partial<GameClassRow> & Pick<GameClassRow, 'code'>): GameClassRow {
  return {
    id: `uuid-${overrides.code}`,
    guildId: '123456789012345678',
    nameVi: overrides.code,
    roleGroup: 'FLEX',
    appEmojiId: null,
    emojiMarkup: '⚔️',
    logoUrl: null,
    colorHex: '#C89B3C',
    sortOrder: 1,
    isActive: true,
    ...overrides,
  };
}

function createMockDb(initialRows: GameClassRow[]) {
  const rows = initialRows.map((row) => ({ ...row }));
  const updatedPayloads: Array<Partial<GameClassRow>> = [];

  const db = {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => {
        expect(table).toBe(gameClasses);
        return {
          where: vi.fn(async () => rows.filter((r) => r.isActive)),
        };
      }),
    })),
    update: vi.fn((table: unknown) => {
      expect(table).toBe(gameClasses);
      return {
        set: vi.fn((payload: Partial<GameClassRow>) => {
          updatedPayloads.push(payload);
          return {
            where: vi.fn(async () => undefined),
          };
        }),
      };
    }),
  };

  return { db, updatedPayloads };
}

function createMockEmojiManager(initial: AppEmojiLike[] = []) {
  const store = new Map<string, AppEmojiLike>(initial.map((emoji) => [emoji.id, emoji]));
  let seq = 1000;

  const fetch = vi.fn(async () => new Map(store));
  const create = vi.fn(async ({ attachment, name }: { attachment: Buffer; name: string }) => {
    expect(Buffer.isBuffer(attachment)).toBe(true);
    const id = String(++seq);
    const created: AppEmojiLike = {
      id,
      name,
      imageURL: () => `https://cdn.discordapp.com/emojis/${id}.png`,
    };
    store.set(id, created);
    return created;
  });
  const del = vi.fn(async (id: string) => {
    store.delete(id);
  });

  const manager: AppEmojiManagerLike = {
    fetch,
    create,
    delete: del,
  };

  return { manager, store, fetch, create, delete: del };
}

describe('Class Logo & Application Emojis Sync', () => {
  describe('buildAppEmojiName', () => {
    it('builds shared default emoji name nth_<code_> in lowercase alphanumeric + underscore', () => {
      expect(buildAppEmojiName('thiet_y')).toBe('nth_thiet_y');
      expect(buildAppEmojiName('Thiet-Y')).toBe('nth_thiet_y');
      expect(buildAppEmojiName('to_van')).toBe('nth_to_van');
    });

    it('builds guild-scoped custom emoji name truncated <= 32 chars without colliding on shared default', () => {
      const guildA = buildAppEmojiName('thiet_y', '111222333444555666');
      const guildB = buildAppEmojiName('thiet_y', '999888777666111222');

      expect(guildA).toBe('nth_thiet_y_555666');
      expect(guildB).toBe('nth_thiet_y_111222');
      expect(guildA).not.toBe('nth_thiet_y');
      expect(guildA).not.toBe(guildB);

      const longA = buildAppEmojiName('very_long_custom_class_name_here', '111222333444555666');
      const longB = buildAppEmojiName('very_long_custom_class_name_here', '999888777666111222');
      expect(longA.length).toBeLessThanOrEqual(32);
      expect(longB.length).toBeLessThanOrEqual(32);
      expect(longA).toMatch(/^[a-z0-9_]{2,32}$/);
      expect(longA).not.toBe(longB);
    });
  });

  describe('normalizeLogoImage', () => {
    it('resizes arbitrary 512x512 PNG to exact 128x128 PNG strictly under 256 KB', async () => {
      const bigPng = await sharp({
        create: {
          width: 512,
          height: 512,
          channels: 4,
          background: { r: 200, g: 50, b: 50, alpha: 1 },
        },
      })
        .png()
        .toBuffer();

      const out = await normalizeLogoImage(bigPng);
      const meta = await sharp(out).metadata();

      expect(meta.format).toBe('png');
      expect(meta.width).toBe(128);
      expect(meta.height).toBe(128);
      expect(out.byteLength).toBeLessThan(MAX_EMOJI_BYTES);
    });

    it('contains non-square WebP upload inside 128x128 transparent PNG canvas', async () => {
      const wideWebp = await sharp({
        create: {
          width: 400,
          height: 200,
          channels: 3,
          background: { r: 30, g: 120, b: 220 },
        },
      })
        .webp()
        .toBuffer();

      const out = await normalizeLogoImage(wideWebp);
      const meta = await sharp(out).metadata();
      const { data } = await sharp(out).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

      expect(meta.format).toBe('png');
      expect(meta.width).toBe(128);
      expect(meta.height).toBe(128);
      expect(out.byteLength).toBeLessThan(MAX_EMOJI_BYTES);
      // Top-left pixel (0, 0) should be transparent padding because 400x200 scales to 128x64 centered vertically.
      expect(data[3]).toBe(0);
    });

    it('rejects empty image buffer', async () => {
      await expect(normalizeLogoImage(Buffer.alloc(0))).rejects.toThrow();
    });
  });

  describe('Pre-generated NTH Assets', () => {
    it('includes all 10 PNG class icons in assets/class-icons/*.png that normalize cleanly under 256 KB', async () => {
      expect(DEFAULT_NTH_CLASSES).toHaveLength(10);

      for (const cls of DEFAULT_NTH_CLASSES) {
        const iconPath = resolve(ICONS_DIR, `${cls.code}.png`);
        expect(existsSync(iconPath), `Missing icon file: ${iconPath}`).toBe(true);

        const srcMeta = await sharp(iconPath).metadata();
        expect(srcMeta.format).toBe('png');
        expect(srcMeta.width).toBe(256);
        expect(srcMeta.height).toBe(256);

        const normalized = await normalizeLogoImage(await sharp(iconPath).toBuffer());
        const normMeta = await sharp(normalized).metadata();
        expect(normMeta.format).toBe('png');
        expect(normMeta.width).toBe(128);
        expect(normMeta.height).toBe(128);
        expect(normalized.byteLength).toBeLessThan(MAX_EMOJI_BYTES);
      }
    });

    it('includes 512x512 PNG bot avatar at assets/bot-avatar-bong-ngoo.png', async () => {
      expect(existsSync(BOT_AVATAR_PATH)).toBe(true);
      const meta = await sharp(BOT_AVATAR_PATH).metadata();
      expect(meta.format).toBe('png');
      expect(meta.width).toBe(512);
      expect(meta.height).toBe(512);
    });
  });

  describe('syncDefaultApplicationEmojis', () => {
    it('reuses existing nth_thiet_y and creates missing nth_to_van without duplicates', async () => {
      const { db, updatedPayloads } = createMockDb([
        makeClassRow({ code: 'thiet_y', appEmojiId: null }),
        makeClassRow({ code: 'to_van', appEmojiId: null }),
      ]);
      const { manager, fetch, create } = createMockEmojiManager([
        {
          id: '111',
          name: 'nth_thiet_y',
          imageURL: () => 'https://cdn.discordapp.com/emojis/111.png',
        },
      ]);

      const result = await syncDefaultApplicationEmojis(
        manager,
        db as never,
        '123456789012345678',
        ICONS_DIR,
      );

      expect(result).toEqual({ created: 1, reused: 1, skipped: 0 });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'nth_to_van',
        }),
      );
      expect(updatedPayloads).toEqual([
        {
          appEmojiId: '111',
          emojiMarkup: '<:nth_thiet_y:111>',
          logoUrl: 'https://cdn.discordapp.com/emojis/111.png',
        },
        {
          appEmojiId: '1001',
          emojiMarkup: '<:nth_to_van:1001>',
          logoUrl: 'https://cdn.discordapp.com/emojis/1001.png',
        },
      ]);
    });

    it('skips rows that already have custom appEmojiId and custom classes without PNG on disk', async () => {
      const { db, updatedPayloads } = createMockDb([
        makeClassRow({ code: 'thiet_y', appEmojiId: 'custom-777' }),
        makeClassRow({ code: 'custom_sect_without_png', appEmojiId: null }),
      ]);
      const { manager, create } = createMockEmojiManager();

      const result = await syncDefaultApplicationEmojis(
        manager,
        db as never,
        '123456789012345678',
        ICONS_DIR,
      );

      expect(result).toEqual({ created: 0, reused: 0, skipped: 2 });
      expect(create).not.toHaveBeenCalled();
      expect(updatedPayloads).toHaveLength(0);
    });
  });

  describe('replaceClassLogo', () => {
    it('creates guild-scoped emoji while preserving shared default nth_<code_>', async () => {
      const guildId = '123456789012345678';
      const { db, updatedPayloads } = createMockDb([
        makeClassRow({ guildId, code: 'thiet_y', appEmojiId: 'shared-111' }),
      ]);
      const { manager, store, create, delete: del } = createMockEmojiManager([
        {
          id: 'shared-111',
          name: 'nth_thiet_y',
          imageURL: () => 'https://cdn.discordapp.com/emojis/shared-111.png',
        },
      ]);

      const customPng = await sharp({
        create: { width: 256, height: 256, channels: 4, background: { r: 20, g: 180, b: 90, alpha: 1 } },
      })
        .png()
        .toBuffer();

      const res = await replaceClassLogo(manager, db as never, guildId, 'thiet_y', customPng);

      expect(del).not.toHaveBeenCalled();
      expect(store.has('shared-111')).toBe(true);
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'nth_thiet_y_345678',
        }),
      );
      expect(res).toEqual({
        appEmojiId: '1001',
        emojiMarkup: '<:nth_thiet_y_345678:1001>',
        logoUrl: 'https://cdn.discordapp.com/emojis/1001.png',
      });
      expect(updatedPayloads).toEqual([res]);
    });

    it('deletes previous guild-scoped custom emoji on subsequent replacement while preserving shared default', async () => {
      const guildId = '123456789012345678';
      const { db, updatedPayloads } = createMockDb([
        makeClassRow({ guildId, code: 'thiet_y', appEmojiId: 'guild-old-222' }),
      ]);
      const { manager, store, create, delete: del } = createMockEmojiManager([
        {
          id: 'shared-111',
          name: 'nth_thiet_y',
          imageURL: () => 'https://cdn.discordapp.com/emojis/shared-111.png',
        },
        {
          id: 'guild-old-222',
          name: 'nth_thiet_y_345678',
          imageURL: () => 'https://cdn.discordapp.com/emojis/guild-old-222.png',
        },
      ]);

      const customPng = await sharp({
        create: { width: 300, height: 300, channels: 4, background: { r: 240, g: 160, b: 30, alpha: 1 } },
      })
        .png()
        .toBuffer();

      const res = await replaceClassLogo(manager, db as never, guildId, 'thiet_y', customPng);

      expect(del).toHaveBeenCalledTimes(1);
      expect(del).toHaveBeenCalledWith('guild-old-222');
      expect(store.has('shared-111')).toBe(true);
      expect(store.has('guild-old-222')).toBe(false);
      expect(create).toHaveBeenCalledTimes(1);
      expect(res).toEqual({
        appEmojiId: '1001',
        emojiMarkup: '<:nth_thiet_y_345678:1001>',
        logoUrl: 'https://cdn.discordapp.com/emojis/1001.png',
      });
      expect(updatedPayloads).toEqual([res]);
    });

    it('throws when classCode does not exist for guild', async () => {
      const { db } = createMockDb([]);
      const { manager } = createMockEmojiManager();
      const png = await sharp({
        create: { width: 64, height: 64, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
      })
        .png()
        .toBuffer();

      await expect(
        replaceClassLogo(manager, db as never, '123456789012345678', 'unknown_class', png),
      ).rejects.toThrow(/unknown_class/i);
    });
  });

  it(
    'does not eagerly create logs/ when importing emoji-sync.service or deploy-commands',
    async () => {
      const tempDir = mkdtempSync(join(tmpdir(), 'nth-emoji-import-'));
      const origCwd = process.cwd();

      try {
        process.chdir(tempDir);
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('VITEST', '');
        vi.resetModules();

        await import('../src/services/emoji-sync.service.js');
        await import('../src/deploy-commands.js');
        expect(existsSync(join(tempDir, 'logs'))).toBe(false);
      } finally {
        process.chdir(origCwd);
        vi.unstubAllEnvs();
        vi.resetModules();
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
    20_000,
  );
});
