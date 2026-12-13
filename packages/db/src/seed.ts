import type { PointRules, RoleGroup } from '@nth/shared';
import type { AppDatabase } from './client.js';
import { aiSettings, gameClasses, guilds, ttsSettings } from './schema.js';

export interface DefaultClassSeed {
  code: string;
  nameVi: string;
  roleGroup: RoleGroup;
  colorHex: string;
  fallbackEmoji: string;
  sortOrder: number;
}

export const DEFAULT_NTH_CLASSES: readonly DefaultClassSeed[] = [
  {
    code: 'thiet_y',
    nameVi: 'Thiết Y',
    roleGroup: 'TANK',
    colorHex: '#C89B3C',
    fallbackEmoji: '🛡️',
    sortOrder: 1,
  },
  {
    code: 'huyet_ha',
    nameVi: 'Huyết Hà',
    roleGroup: 'MELEE_DPS',
    colorHex: '#B91C1C',
    fallbackEmoji: '⚔️',
    sortOrder: 2,
  },
  {
    code: 'than_tuong',
    nameVi: 'Thần Tương',
    roleGroup: 'RANGED_DPS',
    colorHex: '#2563EB',
    fallbackEmoji: '🎶',
    sortOrder: 3,
  },
  {
    code: 'cuu_linh',
    nameVi: 'Cửu Linh',
    roleGroup: 'RANGED_DPS',
    colorHex: '#7C3AED',
    fallbackEmoji: '🔮',
    sortOrder: 4,
  },
  {
    code: 'toai_mong',
    nameVi: 'Toái Mộng',
    roleGroup: 'ASSASSIN',
    colorHex: '#0F766E',
    fallbackEmoji: '🗡️',
    sortOrder: 5,
  },
  {
    code: 'to_van',
    nameVi: 'Tố Vấn',
    roleGroup: 'HEALER',
    colorHex: '#EC4899',
    fallbackEmoji: '🌸',
    sortOrder: 6,
  },
  {
    code: 'long_ngam',
    nameVi: 'Long Ngâm',
    roleGroup: 'MELEE_DPS',
    colorHex: '#0284C7',
    fallbackEmoji: '⚡',
    sortOrder: 7,
  },
  {
    code: 'huyen_co',
    nameVi: 'Huyền Cơ',
    roleGroup: 'RANGED_DPS',
    colorHex: '#D97706',
    fallbackEmoji: '⚙️',
    sortOrder: 8,
  },
  {
    code: 'thuong_lan',
    nameVi: 'Thương Lan',
    roleGroup: 'TANK',
    colorHex: '#0891B2',
    fallbackEmoji: '🌊',
    sortOrder: 9,
  },
  {
    code: 'trieu_quang',
    nameVi: 'Triều Quang',
    roleGroup: 'FLEX',
    colorHex: '#F59E0B',
    fallbackEmoji: '☀️',
    sortOrder: 10,
  },
] as const;

export const DEFAULT_POINT_RULES: PointRules = {
  bangChien: 10,
  scrim: 5,
  bench: 5,
  excused: 0,
  noShow: -5,
};

const VIETNAM_SEASON_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
});

/**
 * Compute default monthly season key (`YYYY-MM`) in Vietnam timezone (`Asia/Ho_Chi_Minh`).
 */
export function getDefaultSeasonKey(now: Date = new Date()): string {
  const parts = VIETNAM_SEASON_FORMATTER.formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  if (!year || !month) {
    throw new Error('Failed to format Vietnam season key');
  }
  return `${year}-${month}`;
}

/**
 * Idempotently seed a guild's base row, 10 default NTH classes, TTS defaults, and AI defaults.
 */
export async function seedGuildDefaults(
  db: AppDatabase,
  guildId: string,
  guildName: string,
  now: Date = new Date(),
): Promise<void> {
  const seasonKey = getDefaultSeasonKey(now);

  await db.transaction(async (tx) => {
    await tx
      .insert(guilds)
      .values({
        guildId,
        name: guildName,
        timezone: 'Asia/Ho_Chi_Minh',
        activeSeasonKey: seasonKey,
        pointRules: DEFAULT_POINT_RULES,
      })
      .onConflictDoUpdate({
        target: guilds.guildId,
        set: {
          name: guildName,
        },
      });

    await tx
      .insert(gameClasses)
      .values(
        DEFAULT_NTH_CLASSES.map((cls) => ({
          guildId,
          code: cls.code,
          nameVi: cls.nameVi,
          roleGroup: cls.roleGroup,
          emojiMarkup: cls.fallbackEmoji,
          colorHex: cls.colorHex,
          sortOrder: cls.sortOrder,
          isActive: true,
        })),
      )
      .onConflictDoNothing({
        target: [gameClasses.guildId, gameClasses.code],
      });

    await tx
      .insert(ttsSettings)
      .values({ guildId })
      .onConflictDoNothing({ target: ttsSettings.guildId });

    await tx
      .insert(aiSettings)
      .values({ guildId })
      .onConflictDoNothing({ target: aiSettings.guildId });
  });
}
