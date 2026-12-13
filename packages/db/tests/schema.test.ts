import { describe, expect, it, vi } from 'vitest';
import { getTableName } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from '../src/schema.js';
import {
  DEFAULT_NTH_CLASSES,
  DEFAULT_POINT_RULES,
  getDefaultSeasonKey,
  seedGuildDefaults,
} from '../src/seed.js';
import { buildPostgresOptions, createDb } from '../src/client.js';

function getUniqueConstraintColumns(table: Parameters<typeof getTableConfig>[0]): string[][] {
  return getTableConfig(table).uniqueConstraints.map((u) => u.columns.map((c) => c.name));
}

function getIndexColumns(table: Parameters<typeof getTableConfig>[0]): string[][] {
  return getTableConfig(table).indexes.map((idx) =>
    idx.config.columns.map((col) => ('name' in col && typeof col.name === 'string' ? col.name : '')),
  );
}

describe('PostgreSQL 12-Table Schema', () => {
  it('defines all 12 required tables with exact SQL names', () => {
    const tableNames = [
      schema.guilds,
      schema.gameClasses,
      schema.memberProfiles,
      schema.events,
      schema.eventSignups,
      schema.eventSquads,
      schema.squadAssignments,
      schema.guildPointLedger,
      schema.ttsSettings,
      schema.ttsDictionary,
      schema.aiSettings,
      schema.webSyncJobs,
    ].map((table) => getTableName(table));

    expect(tableNames).toEqual([
      'guilds',
      'game_classes',
      'member_profiles',
      'events',
      'event_signups',
      'event_squads',
      'squad_assignments',
      'guild_point_ledger',
      'tts_settings',
      'tts_dictionary',
      'ai_settings',
      'web_sync_jobs',
    ]);
  });

  it('enforces required unique constraints across all 6 constrained tables', () => {
    expect(getUniqueConstraintColumns(schema.gameClasses)).toContainEqual(['guild_id', 'code']);
    expect(getUniqueConstraintColumns(schema.memberProfiles)).toContainEqual([
      'guild_id',
      'discord_user_id',
    ]);
    expect(getUniqueConstraintColumns(schema.eventSignups)).toContainEqual([
      'event_id',
      'discord_user_id',
    ]);
    expect(getUniqueConstraintColumns(schema.eventSquads)).toContainEqual([
      'event_id',
      'squad_index',
    ]);

    const squadAssignUniques = getUniqueConstraintColumns(schema.squadAssignments);
    expect(squadAssignUniques).toContainEqual(['event_id', 'discord_user_id']);
    expect(squadAssignUniques).toContainEqual(['squad_id', 'slot_index']);

    expect(getUniqueConstraintColumns(schema.ttsDictionary)).toContainEqual(['guild_id', 'slang']);
  });

  it('defines required composite indexes for events, ledger, and web_sync_jobs', () => {
    expect(getIndexColumns(schema.events)).toContainEqual(['status', 'start_at']);

    const ledgerIndexes = getIndexColumns(schema.guildPointLedger);
    expect(ledgerIndexes).toContainEqual(['guild_id', 'season_key', 'discord_user_id']);
    expect(ledgerIndexes).toContainEqual(['event_id', 'discord_user_id', 'category']);

    expect(getIndexColumns(schema.webSyncJobs)).toContainEqual(['status', 'created_at']);
  });

  it('configures expected defaults on guilds, events, tts_settings, and web_sync_jobs', () => {
    const guildCols = Object.fromEntries(
      getTableConfig(schema.guilds).columns.map((c) => [c.name, c]),
    );
    expect(guildCols.timezone.default).toBe('Asia/Ho_Chi_Minh');
    expect(guildCols.command_prefix.default).toBe('boo');
    expect(guildCols.sheet_sync_enabled.default).toBe(false);

    const eventCols = Object.fromEntries(
      getTableConfig(schema.events).columns.map((c) => [c.name, c]),
    );
    expect(eventCols.match_result.default).toBe('PENDING');
    expect(eventCols.max_players.default).toBe(60);
    expect(eventCols.party_size.default).toBe(6);
    expect(eventCols.status.default).toBe('OPEN');
    expect(eventCols.remind_before_mins.default).toBe(60);
    expect(eventCols.reminder_sent.default).toBe(false);

    const ttsCols = Object.fromEntries(
      getTableConfig(schema.ttsSettings).columns.map((c) => [c.name, c]),
    );
    expect(ttsCols.default_voice.default).toBe('vi-VN-HoaiMyNeural');
    expect(ttsCols.speech_rate.default).toBe('+0%');
    expect(ttsCols.max_chars.default).toBe(250);
    expect(ttsCols.idle_disconnect_secs.default).toBe(300);
    expect(ttsCols.read_author_name.default).toBe(false);
    expect(ttsCols.ignored_prefixes.default).toEqual(['!', '/', '.']);

    const webJobCols = Object.fromEntries(
      getTableConfig(schema.webSyncJobs).columns.map((c) => [c.name, c]),
    );
    expect(webJobCols.status.default).toBe('PENDING');
  });

  it('configures cascade and set-null foreign key delete rules appropriately', () => {
    const profileFks = getTableConfig(schema.memberProfiles).foreignKeys.map((fk) => ({
      cols: fk.reference().columns.map((c) => c.name),
      onDelete: fk.onDelete,
    }));
    expect(profileFks).toContainEqual({ cols: ['guild_id'], onDelete: 'cascade' });
    expect(profileFks).toContainEqual({ cols: ['primary_class_id'], onDelete: 'set null' });
    expect(profileFks).toContainEqual({ cols: ['secondary_class_id'], onDelete: 'set null' });

    const ledgerFks = getTableConfig(schema.guildPointLedger).foreignKeys.map((fk) => ({
      cols: fk.reference().columns.map((c) => c.name),
      onDelete: fk.onDelete,
    }));
    expect(ledgerFks).toContainEqual({ cols: ['guild_id'], onDelete: 'cascade' });
    expect(ledgerFks).toContainEqual({ cols: ['event_id'], onDelete: 'set null' });
  });
});

describe('Supabase Pooler Client Config', () => {
  it('enforces prepare: false, max: 10, and idle_timeout: 20 for Supavisor compatibility', () => {
    const supabaseOpts = buildPostgresOptions(
      'postgresql://postgres.xxxx:password@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres',
    );
    expect(supabaseOpts.prepare).toBe(false);
    expect(supabaseOpts.max).toBe(10);
    expect(supabaseOpts.idle_timeout).toBe(20);
    expect(supabaseOpts.ssl).toBe('require');

    const localOpts = buildPostgresOptions('postgresql://user:pass@localhost:5432/nth');
    expect(localOpts.prepare).toBe(false);
    expect(localOpts.ssl).toBeUndefined();

    const explicitDisableOpts = buildPostgresOptions(
      'postgresql://postgres.xxxx:password@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=disable',
    );
    expect(explicitDisableOpts.ssl).toBeUndefined();
  });

  it('creates a db handle with db, sql, close, and ping helpers', async () => {
    const handle = createDb('postgresql://user:pass@127.0.0.1:5432/nth_test');
    expect(handle.db).toBeDefined();
    expect(handle.sql).toBeDefined();
    expect(typeof handle.close).toBe('function');
    expect(typeof handle.ping).toBe('function');
    await handle.close();
  });
});

describe('10-Class NTH Seed & Default Point Rules', () => {
  it('defines exact 10 Nghịch Thủy Hàn sects in order with roleGroup, colorHex, and fallbackEmoji', () => {
    expect(DEFAULT_NTH_CLASSES).toHaveLength(10);
    expect(
      DEFAULT_NTH_CLASSES.map((c) => ({
        code: c.code,
        nameVi: c.nameVi,
        roleGroup: c.roleGroup,
        colorHex: c.colorHex,
        fallbackEmoji: c.fallbackEmoji,
      })),
    ).toEqual([
      {
        code: 'thiet_y',
        nameVi: 'Thiết Y',
        roleGroup: 'TANK',
        colorHex: '#C89B3C',
        fallbackEmoji: '🛡️',
      },
      {
        code: 'huyet_ha',
        nameVi: 'Huyết Hà',
        roleGroup: 'MELEE_DPS',
        colorHex: '#B91C1C',
        fallbackEmoji: '⚔️',
      },
      {
        code: 'than_tuong',
        nameVi: 'Thần Tương',
        roleGroup: 'RANGED_DPS',
        colorHex: '#2563EB',
        fallbackEmoji: '🎶',
      },
      {
        code: 'cuu_linh',
        nameVi: 'Cửu Linh',
        roleGroup: 'RANGED_DPS',
        colorHex: '#7C3AED',
        fallbackEmoji: '🔮',
      },
      {
        code: 'toai_mong',
        nameVi: 'Toái Mộng',
        roleGroup: 'ASSASSIN',
        colorHex: '#0F766E',
        fallbackEmoji: '🗡️',
      },
      {
        code: 'to_van',
        nameVi: 'Tố Vấn',
        roleGroup: 'HEALER',
        colorHex: '#EC4899',
        fallbackEmoji: '🌸',
      },
      {
        code: 'long_ngam',
        nameVi: 'Long Ngâm',
        roleGroup: 'MELEE_DPS',
        colorHex: '#0284C7',
        fallbackEmoji: '⚡',
      },
      {
        code: 'huyen_co',
        nameVi: 'Huyền Cơ',
        roleGroup: 'RANGED_DPS',
        colorHex: '#D97706',
        fallbackEmoji: '⚙️',
      },
      {
        code: 'thuong_lan',
        nameVi: 'Thương Lan',
        roleGroup: 'TANK',
        colorHex: '#0891B2',
        fallbackEmoji: '🌊',
      },
      {
        code: 'trieu_quang',
        nameVi: 'Triều Quang',
        roleGroup: 'FLEX',
        colorHex: '#F59E0B',
        fallbackEmoji: '☀️',
      },
    ]);
  });

  it('defines exact DEFAULT_POINT_RULES and computes YYYY-MM season key', () => {
    expect(DEFAULT_POINT_RULES).toEqual({
      bangChien: 10,
      scrim: 5,
      bench: 5,
      excused: 0,
      noShow: -5,
    });
    expect(getDefaultSeasonKey(new Date('2026-12-12T10:00:00Z'))).toBe('2026-12');
  });

  it('seeds guild, 10 classes, tts_settings, and ai_settings idempotently inside a transaction', async () => {
    const insertCalls: Array<{ table: unknown; values: unknown }> = [];
    const tx = {
      insert: vi.fn((table: unknown) => ({
        values: vi.fn((values: unknown) => {
          insertCalls.push({ table, values });
          return {
            onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
            onConflictDoNothing: vi.fn().mockResolvedValue(undefined),
          };
        }),
      })),
    };
    const fakeDb = {
      transaction: vi.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
    };

    await seedGuildDefaults(
      fakeDb as never,
      'guild-123',
      'Tuyet Dinh Bang',
      new Date('2026-12-12T10:00:00Z'),
    );

    expect(fakeDb.transaction).toHaveBeenCalledTimes(1);
    expect(insertCalls.map((c) => c.table)).toEqual([
      schema.guilds,
      schema.gameClasses,
      schema.ttsSettings,
      schema.aiSettings,
    ]);
    expect(insertCalls[0].values).toMatchObject({
      guildId: 'guild-123',
      name: 'Tuyet Dinh Bang',
      activeSeasonKey: '2026-12',
      pointRules: DEFAULT_POINT_RULES,
    });
    expect(Array.isArray(insertCalls[1].values)).toBe(true);
    expect(insertCalls[1].values as unknown[]).toHaveLength(10);
  });
});
