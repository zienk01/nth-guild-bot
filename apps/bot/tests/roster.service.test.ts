import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import {
  ButtonStyle,
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import {
  events,
  eventSignups,
  gameClasses,
  guilds,
  memberProfiles,
  type EventRow,
  type GameClassRow,
} from '@nth/db';
import { createLogger, loadEnv, type AppEnv } from '@nth/shared';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';
import { routeInteraction } from '../src/events/interactionCreate.js';
import { createCommandRegistry } from '../src/commands/index.js';
import {
  buildSignupActionRow,
  createGuildEvent,
  loadEventRosterSnapshot,
  parseVietnamDateTime,
  refreshEventMessage,
  renderEventRosterEmbeds,
  upsertEventSignup,
  type EventRosterSnapshot,
} from '../src/services/roster.service.js';
import type { BotContext } from '../src/types.js';

function makeTestEnv(): AppEnv {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'debug',
    DISCORD_TOKEN: 'test-token',
    DISCORD_CLIENT_ID: '1234567890',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/nth',
    DEBUG_HTTP_HOST: '127.0.0.1',
    DEBUG_HTTP_PORT: '0',
  });
}

function makeDefaultClasses(guildId = 'g1'): GameClassRow[] {
  return [
    {
      id: 'cls-thiet-y',
      guildId,
      code: 'thiet_y',
      nameVi: 'Thiết Y',
      roleGroup: 'TANK',
      appEmojiId: '100000000000000001',
      emojiMarkup: '<:nth_thiet_y:100000000000000001>',
      logoUrl: 'https://cdn.discordapp.com/emojis/100000000000000001.png',
      colorHex: '#C89B3C',
      sortOrder: 1,
      isActive: true,
    },
    {
      id: 'cls-to-van',
      guildId,
      code: 'to_van',
      nameVi: 'Tố Vấn',
      roleGroup: 'HEALER',
      appEmojiId: '100000000000000006',
      emojiMarkup: '<:nth_to_van:100000000000000006>',
      logoUrl: 'https://cdn.discordapp.com/emojis/100000000000000006.png',
      colorHex: '#EC4899',
      sortOrder: 6,
      isActive: true,
    },
    {
      id: 'cls-than-tuong',
      guildId,
      code: 'than_tuong',
      nameVi: 'Thần Tương',
      roleGroup: 'RANGED_DPS',
      appEmojiId: '100000000000000003',
      emojiMarkup: '<:nth_than_tuong:100000000000000003>',
      logoUrl: 'https://cdn.discordapp.com/emojis/100000000000000003.png',
      colorHex: '#2563EB',
      sortOrder: 3,
      isActive: true,
    },
    {
      id: 'cls-inactive',
      guildId,
      code: 'hidden_class',
      nameVi: 'Phái Ẩn',
      roleGroup: 'FLEX',
      appEmojiId: null,
      emojiMarkup: '❔',
      logoUrl: null,
      colorHex: '#999999',
      sortOrder: 99,
      isActive: false,
    },
  ];
}

function makeEventRow(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    guildId: 'g1',
    eventType: 'BANG_CHIEN_60',
    title: 'Bang Chiến Thứ 7 vs Thiên Long',
    description: null,
    opponentName: 'Thiên Long',
    matchResult: 'PENDING',
    startAt: new Date('2026-12-20T13:00:00.000Z'),
    maxPlayers: 60,
    partySize: 6,
    channelId: 'ch-event-1',
    messageId: 'msg-event-1',
    voiceChannelIds: ['vc-1'],
    voiceCategoryId: 'cat-bc',
    pinnedToMainSheet: false,
    discordScheduledEventId: null,
    status: 'OPEN',
    recurrenceCron: null,
    remindBeforeMins: 60,
    reminderSent: false,
    createdBy: 'officer-1',
    createdAt: new Date('2026-12-12T09:00:00.000Z'),
    ...overrides,
  };
}

function make65SignupSnapshot(): EventRosterSnapshot {
  const classes = makeDefaultClasses('g1').filter((c) => c.isActive);
  const event = makeEventRow();
  const signups = Array.from({ length: 65 }, (_, i) => {
    const cls = classes[i % classes.length]!;
    return {
      discordUserId: `100000000000000${String(i).padStart(3, '0')}`,
      status: 'CONFIRMED' as const,
      classId: cls.id,
      classCode: cls.code,
      classNameVi: cls.nameVi,
      classEmoji: cls.emojiMarkup,
      ign: `CaoThu_${String(i + 1).padStart(2, '0')}`,
      combatPower: 185_000 - i * 250,
      note: null,
      signedAt: new Date(1_700_000_000_000 + i * 1000),
    };
  });

  return { event, signups, classes };
}

interface MockRosterDbState {
  guildRows: Array<Record<string, unknown>>;
  classRows: Array<Record<string, unknown>>;
  profileRows: Array<Record<string, unknown>>;
  eventRows: Array<Record<string, unknown>>;
  signupRows: Array<Record<string, unknown>>;
}

function makeMockRosterDb(initial: Partial<MockRosterDbState> = {}) {
  let seq = 1;
  const state: MockRosterDbState = {
    guildRows: initial.guildRows ?? [
      {
        guildId: 'g1',
        name: 'Nghịch Thủy Hàn',
        timezone: 'Asia/Ho_Chi_Minh',
        activeSeasonKey: '2026-12',
        guildMasterRoleId: 'gm-role',
        officerRoleId: 'off-role',
        memberRoleId: 'member-role',
        defaultEventChannelId: 'ch-event-1',
        welcomeChannelId: null,
      },
    ],
    classRows: initial.classRows ?? makeDefaultClasses('g1').map((c) => ({ ...c })),
    profileRows: initial.profileRows ?? [],
    eventRows: initial.eventRows ?? [],
    signupRows: initial.signupRows ?? [],
  };

  function getRowsForTable(table: unknown): Array<Record<string, unknown>> {
    if (table === guilds) return state.guildRows;
    if (table === gameClasses) return state.classRows;
    if (table === memberProfiles) return state.profileRows;
    if (table === events) return state.eventRows;
    if (table === eventSignups) return state.signupRows;
    return [];
  }

  function buildColumnMap(table: unknown): Map<string, string> {
    const cols = getTableColumns(table as never);
    const map = new Map<string, string>();
    for (const [propKey, col] of Object.entries(cols)) {
      map.set((col as { name: string }).name, propKey);
    }
    return map;
  }

  function matchesWhereExpr(
    colMap: Map<string, string>,
    row: Record<string, unknown>,
    expr: unknown,
  ): boolean {
    if (!expr || typeof expr !== 'object' || !('queryChunks' in expr)) {
      return true;
    }
    const chunks = (expr as { queryChunks: unknown[] }).queryChunks;
    const isEqExpr = chunks.some(
      (c) =>
        c !== null &&
        typeof c === 'object' &&
        'value' in c &&
        Array.isArray((c as { value: unknown }).value) &&
        (c as { value: unknown[] }).value[0] === ' = ',
    );
    if (isEqExpr) {
      const colChunk = chunks.find(
        (c) => c !== null && typeof c === 'object' && 'name' in c && 'columnType' in c,
      ) as { name: string } | undefined;
      const paramChunk = chunks.find(
        (c) =>
          c !== null &&
          typeof c === 'object' &&
          'value' in c &&
          !Array.isArray((c as { value: unknown }).value),
      ) as { value: unknown } | undefined;
      if (!colChunk || !paramChunk) {
        return true;
      }
      const propKey = colMap.get(colChunk.name) ?? colChunk.name;
      return row[propKey] === paramChunk.value;
    }

    const nested = chunks.filter(
      (c) => c !== null && typeof c === 'object' && 'queryChunks' in c,
    );
    if (nested.length === 0) {
      return true;
    }
    const hasOr = chunks.some(
      (c) =>
        c !== null &&
        typeof c === 'object' &&
        'value' in c &&
        Array.isArray((c as { value: unknown }).value) &&
        (c as { value: unknown[] }).value[0] === ' or ',
    );
    return hasOr
      ? nested.some((sub) => matchesWhereExpr(colMap, row, sub))
      : nested.every((sub) => matchesWhereExpr(colMap, row, sub));
  }

  const db = {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => {
        const rows = getRowsForTable(table);
        const colMap = buildColumnMap(table);
        const sortRows = (list: Array<Record<string, unknown>>) => {
          const copy = [...list];
          if (table === gameClasses) {
            copy.sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0));
          } else if (table === events) {
            copy.sort(
              (a, b) =>
                new Date(a.startAt as Date | string).getTime() -
                new Date(b.startAt as Date | string).getTime(),
            );
          } else if (table === eventSignups) {
            copy.sort(
              (a, b) =>
                new Date(a.signedAt as Date | string).getTime() -
                new Date(b.signedAt as Date | string).getTime(),
            );
          }
          return copy;
        };

        const makeResult = (filtered: Array<Record<string, unknown>>) => {
          const promise = Promise.resolve(filtered) as Promise<typeof filtered> & {
            limit: (n: number) => Promise<typeof filtered>;
            orderBy: () => Promise<typeof filtered> & {
              limit: (n: number) => Promise<typeof filtered>;
            };
          };
          promise.limit = vi.fn(async (n: number) => filtered.slice(0, n));
          promise.orderBy = vi.fn(() => {
            const sorted = sortRows(filtered);
            const ordered = Promise.resolve(sorted) as Promise<typeof sorted> & {
              limit: (n: number) => Promise<typeof sorted>;
            };
            ordered.limit = vi.fn(async (n: number) => sorted.slice(0, n));
            return ordered;
          });
          return promise;
        };

        return {
          where: vi.fn((whereExpr?: unknown) =>
            makeResult(rows.filter((row) => matchesWhereExpr(colMap, row, whereExpr))),
          ),
        };
      }),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((val: Record<string, unknown> | Array<Record<string, unknown>>) => {
        const items = Array.isArray(val) ? val : [val];
        let appliedRows: Array<Record<string, unknown>> = [];
        let applied = false;

        const applyInsert = (conflictPatch?: Record<string, unknown>) => {
          if (applied) return appliedRows;
          applied = true;
          const out: Array<Record<string, unknown>> = [];
          if (table === events) {
            for (const item of items) {
              const row: Record<string, unknown> = {
                id: item.id ?? `evt-uuid-${seq++}`,
                description: null,
                opponentName: null,
                matchResult: 'PENDING',
                maxPlayers: 60,
                partySize: 6,
                channelId: null,
                messageId: null,
                voiceChannelIds: [],
                voiceCategoryId: null,
                pinnedToMainSheet: false,
                discordScheduledEventId: null,
                status: 'OPEN',
                recurrenceCron: null,
                remindBeforeMins: 60,
                reminderSent: false,
                createdAt: new Date(),
                ...item,
              };
              state.eventRows.push(row);
              out.push(row);
            }
          } else if (table === eventSignups) {
            for (const item of items) {
              const idx = state.signupRows.findIndex(
                (r) => r.eventId === item.eventId && r.discordUserId === item.discordUserId,
              );
              if (idx >= 0) {
                state.signupRows[idx] = {
                  ...state.signupRows[idx],
                  ...(conflictPatch ?? item),
                };
                out.push(state.signupRows[idx]!);
              } else {
                const row: Record<string, unknown> = {
                  id: `sig-uuid-${seq++}`,
                  attendanceStatus: 'PENDING',
                  note: null,
                  combatPowerSnapshot: 0,
                  signedAt: new Date(),
                  updatedAt: new Date(),
                  ...item,
                };
                state.signupRows.push(row);
                out.push(row);
              }
            }
          }
          appliedRows = out;
          return out;
        };

        const chain = Promise.resolve().then(() => applyInsert()) as Promise<
          Array<Record<string, unknown>>
        > & {
          returning: () => Promise<Array<Record<string, unknown>>>;
          onConflictDoUpdate: (opts?: { set?: Record<string, unknown> }) => Promise<
            Array<Record<string, unknown>>
          > & {
            returning: () => Promise<Array<Record<string, unknown>>>;
          };
          onConflictDoNothing: () => Promise<Array<Record<string, unknown>>>;
        };
        chain.returning = vi.fn(async () => applyInsert());
        chain.onConflictDoUpdate = vi.fn((opts?: { set?: Record<string, unknown> }) => {
          const p = Promise.resolve().then(() =>
            applyInsert(opts?.set),
          ) as Promise<Array<Record<string, unknown>>> & {
            returning: () => Promise<Array<Record<string, unknown>>>;
          };
          p.returning = vi.fn(async () => applyInsert(opts?.set));
          return p;
        }) as never;
        chain.onConflictDoNothing = vi.fn(async () => applyInsert());
        return chain;
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((patch: Record<string, unknown>) => ({
        where: vi.fn((whereExpr?: unknown) => {
          const rows = getRowsForTable(table);
          const colMap = buildColumnMap(table);
          const updated: Array<Record<string, unknown>> = [];
          for (let i = 0; i < rows.length; i++) {
            if (matchesWhereExpr(colMap, rows[i]!, whereExpr)) {
              rows[i] = { ...rows[i]!, ...patch };
              updated.push(rows[i]!);
            }
          }
          const promise = Promise.resolve(updated) as Promise<typeof updated> & {
            returning: () => Promise<typeof updated>;
          };
          promise.returning = vi.fn(async () => updated);
          return promise;
        }),
      })),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };

  return { db, state };
}

function makeMember(roleIds: string[] = ['member-role']) {
  const roleMap = new Map(roleIds.map((id) => [id, { id }]));
  return {
    roles: { cache: roleMap },
    permissions: {
      has: vi.fn((perm: bigint) => {
        if (perm === PermissionFlagsBits.Administrator) return false;
        if (perm === PermissionFlagsBits.ManageGuild) return false;
        return false;
      }),
    },
  };
}

function makeRosterContext(initial: Partial<MockRosterDbState> = {}) {
  const { db, state } = makeMockRosterDb(initial);
  const registry = createCommandRegistry();
  const sheetsSync = {
    schedule: vi.fn(),
    flushNow: vi.fn(async () => undefined),
  };

  const ctx: BotContext = {
    env: makeTestEnv(),
    db: db as never,
    dbPing: async () => 3,
    logger: createLogger('roster-test', { writeToFile: false, level: 'debug' }),
    diagnostics: new RuntimeDiagnostics(),
    commands: registry.commands,
    buttonHandlers: registry.buttonHandlers,
    selectHandlers: registry.selectHandlers,
    modalHandlers: registry.modalHandlers,
    sheetsSync,
  };

  return { ctx, state, sheetsSync };
}

describe('Roster Service & Signup UI', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds exactly 5 buttons in 1 ActionRow (Tham gia, Đổi phái, Dự bị, Vào trễ, Xin vắng) and respects locked state', () => {
    const unlockedRow = buildSignupActionRow('evt-1', false);
    expect(unlockedRow.components).toHaveLength(5);

    const unlockedJson = unlockedRow.components.map((c) => c.toJSON() as Record<string, unknown>);
    expect(unlockedJson.map((b) => b.custom_id)).toEqual([
      'evt:join:evt-1',
      'evt:class:evt-1',
      'evt:bench:evt-1',
      'evt:late:evt-1',
      'evt:absent:evt-1',
    ]);
    expect(unlockedJson.map((b) => b.label)).toEqual([
      'Tham gia',
      'Đổi phái',
      'Dự bị',
      'Vào trễ',
      'Xin vắng',
    ]);
    expect(unlockedJson.map((b) => b.style)).toEqual([
      ButtonStyle.Success,
      ButtonStyle.Primary,
      ButtonStyle.Secondary,
      ButtonStyle.Secondary,
      ButtonStyle.Danger,
    ]);
    expect(unlockedJson.every((b) => b.disabled === false)).toBe(true);

    const lockedRow = buildSignupActionRow('evt-1', true);
    const lockedJson = lockedRow.components.map((c) => c.toJSON() as Record<string, unknown>);
    expect(lockedJson.every((b) => b.disabled === true)).toBe(true);
  });

  it('parses Vietnam UTC+7 datetime string DD/MM HH:mm and DD/MM/YYYY HH:mm accurately and rejects invalid dates', () => {
    const dt = parseVietnamDateTime('20/12 20:00', 2026);
    expect(dt.toISOString()).toBe('2026-12-20T13:00:00.000Z');

    // Crosses UTC midnight backward accurately (02:00 UTC+7 = 19:00 UTC previous day)
    expect(parseVietnamDateTime('01/01 02:00', 2026).toISOString()).toBe(
      '2025-12-31T19:00:00.000Z',
    );
    expect(parseVietnamDateTime('05/03/2027 07:30').toISOString()).toBe(
      '2027-03-05T00:30:00.000Z',
    );
    expect(parseVietnamDateTime('29/02/2024 19:00').toISOString()).toBe(
      '2024-02-29T12:00:00.000Z',
    );

    const invalidInputs = [
      '',
      'abc',
      '2026-12-20 20:00',
      '20/12',
      '31/02 20:00',
      '29/02/2026 20:00',
      '31/04 19:00',
      '20/13 20:00',
      '00/12 20:00',
      '20/12 24:00',
      '20/12 20:60',
      '20/12 20:5',
    ];
    for (const bad of invalidInputs) {
      expect(() => parseVietnamDateTime(bad, 2026)).toThrow();
    }
  });

  it('renders 65 signups with class emojis into valid Embeds under 6000 chars each and <= 1024 chars per field', () => {
    const snapshot = make65SignupSnapshot();
    const embeds = renderEventRosterEmbeds(snapshot);

    expect(embeds.length).toBeGreaterThanOrEqual(1);
    const allEmbedJson = embeds.map((e) => e.toJSON());

    for (const json of allEmbedJson) {
      expect(JSON.stringify(json).length).toBeLessThan(6000);
      for (const field of json.fields ?? []) {
        expect(field.name.length).toBeLessThanOrEqual(256);
        expect(field.value.length).toBeLessThanOrEqual(1024);
      }
    }

    const combinedText = JSON.stringify(allEmbedJson);
    const unix = Math.floor(snapshot.event.startAt.getTime() / 1000);
    expect(combinedText).toContain('Bang Chiến Thứ 7 vs Thiên Long');
    expect(combinedText).toContain(`<t:${unix}:F>`);
    expect(combinedText).toContain(`<t:${unix}:R>`);
    expect(combinedText).toContain('Thiên Long');
    expect(combinedText).toContain('65/60');
    expect(combinedText).toContain('<:nth_to_van:100000000000000006>');
    expect(combinedText).toContain('CaoThu_01');
    expect(combinedText).toContain('CaoThu_65');
  });

  it('paginates heavy 90-signup multi-status rosters across multiple Embeds while staying under Discord caps', () => {
    const classes = makeDefaultClasses('g1').filter((c) => c.isActive);
    const event = makeEventRow({ maxPlayers: 60 });
    const signups = [
      ...Array.from({ length: 65 }, (_, i) => {
        const cls = classes[i % classes.length]!;
        return {
          discordUserId: `200000000000000${String(i).padStart(3, '0')}`,
          status: 'CONFIRMED' as const,
          classId: cls.id,
          classCode: cls.code,
          classNameVi: cls.nameVi,
          classEmoji: cls.emojiMarkup,
          ign: `DaiHiepRatDai_${String(i + 1).padStart(2, '0')}`,
          combatPower: 220_000 - i * 100,
          note: null,
          signedAt: new Date(1_700_000_000_000 + i * 1000),
        };
      }),
      ...Array.from({ length: 15 }, (_, i) => {
        const cls = classes[i % classes.length]!;
        return {
          discordUserId: `300000000000000${String(i).padStart(3, '0')}`,
          status: 'BENCH' as const,
          classId: cls.id,
          classCode: cls.code,
          classNameVi: cls.nameVi,
          classEmoji: cls.emojiMarkup,
          ign: `DuBi_${String(i + 1).padStart(2, '0')}`,
          combatPower: 150_000,
          note: 'Sẵn sàng online kênh chờ từ 19:45',
          signedAt: new Date(1_700_000_100_000 + i * 1000),
        };
      }),
      ...Array.from({ length: 10 }, (_, i) => {
        const cls = classes[i % classes.length]!;
        return {
          discordUserId: `400000000000000${String(i).padStart(3, '0')}`,
          status: 'ABSENT' as const,
          classId: cls.id,
          classCode: cls.code,
          classNameVi: cls.nameVi,
          classEmoji: cls.emojiMarkup,
          ign: `XinVang_${String(i + 1).padStart(2, '0')}`,
          combatPower: 140_000,
          note: 'Bận lịch tăng ca đột xuất ở công ty nên xin phép vắng mặt trận này',
          signedAt: new Date(1_700_000_200_000 + i * 1000),
        };
      }),
    ];

    const embeds = renderEventRosterEmbeds({ event, signups, classes });
    expect(embeds.length).toBeGreaterThanOrEqual(2);
    for (const embed of embeds) {
      const json = embed.toJSON();
      expect(JSON.stringify(json).length).toBeLessThan(6000);
      expect((json.fields ?? []).length).toBeLessThanOrEqual(25);
      for (const field of json.fields ?? []) {
        expect(field.value.length).toBeLessThanOrEqual(1024);
      }
    }
  });

  it('persists events, upserts signups with combat power snapshot, loads snapshot, and refreshes Discord message', async () => {
    const { db, state } = makeMockRosterDb({
      profileRows: [
        {
          id: 'prof-1',
          guildId: 'g1',
          discordUserId: 'u1',
          ign: 'HoaVôKhuyết',
          primaryClassId: 'cls-to-van',
          secondaryClassId: null,
          combatPower: 192_500,
          updatedAt: new Date(),
        },
      ],
    });

    const created = await createGuildEvent(db as never, {
      guildId: 'g1',
      eventType: 'RAID_6',
      title: 'Phó bản 6 người tối nay',
      startAt: new Date('2026-12-20T13:00:00.000Z'),
      channelId: 'ch-event-1',
      messageId: 'msg-raid-1',
      createdBy: 'officer-1',
    });
    expect(created.maxPlayers).toBe(6);
    expect(created.partySize).toBe(6);
    expect(state.eventRows).toHaveLength(1);

    const signup = await upsertEventSignup(db as never, {
      eventId: created.id,
      guildId: 'g1',
      userId: 'u1',
      classId: 'cls-to-van',
      status: 'CONFIRMED',
      note: null,
    });
    expect(signup.combatPowerSnapshot).toBe(192_500);

    const snap = await loadEventRosterSnapshot(db as never, created.id);
    expect(snap).not.toBeNull();
    expect(snap!.signups).toHaveLength(1);
    expect(snap!.signups[0]).toMatchObject({
      discordUserId: 'u1',
      ign: 'HoaVôKhuyết',
      classCode: 'to_van',
      classEmoji: '<:nth_to_van:100000000000000006>',
      combatPower: 192_500,
    });

    const editMessage = vi.fn(async () => undefined);
    const fakeClient = {
      channels: {
        fetch: vi.fn(async () => ({
          isTextBased: () => true,
          messages: {
            fetch: vi.fn(async () => ({ edit: editMessage })),
          },
        })),
      },
    };

    await refreshEventMessage(fakeClient as never, db as never, created.id);
    expect(editMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
        components: expect.arrayContaining([expect.any(Object)]),
      }),
    );
  });

  it('handles 5-button signup interactions: profile quick-join, no-profile class select, class switch, bench/late, and immediate modal for absent', async () => {
    const eventRow = makeEventRow();
    const { ctx, state, sheetsSync } = makeRosterContext({
      eventRows: [{ ...eventRow }],
      profileRows: [
        {
          id: 'prof-u1',
          guildId: 'g1',
          discordUserId: 'u-with-profile',
          ign: 'TiểuTố',
          primaryClassId: 'cls-to-van',
          secondaryClassId: null,
          combatPower: 175_000,
          updatedAt: new Date(),
        },
      ],
    });

    const editMessage = vi.fn(async () => undefined);
    const fakeClient = {
      channels: {
        fetch: vi.fn(async () => ({
          isTextBased: () => true,
          messages: {
            fetch: vi.fn(async () => ({ edit: editMessage })),
          },
        })),
      },
    };

    // 1. evt:join with profile -> immediate CONFIRMED + message refresh + sheets schedule
    const joinProfileBtn = {
      id: 'b-join-1',
      guildId: 'g1',
      user: { id: 'u-with-profile' },
      customId: `evt:join:${eventRow.id}`,
      member: makeMember(),
      client: fakeClient,
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => true,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };
    await routeInteraction(joinProfileBtn as never, ctx);
    expect(joinProfileBtn.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(state.signupRows).toHaveLength(1);
    expect(state.signupRows[0]).toMatchObject({
      discordUserId: 'u-with-profile',
      classId: 'cls-to-van',
      status: 'CONFIRMED',
    });
    expect(editMessage).toHaveBeenCalledTimes(1);
    expect(sheetsSync.schedule).toHaveBeenCalledWith('g1', eventRow.id);

    // 2. evt:join WITHOUT profile -> Ephemeral StringSelectMenu (excluding inactive class)
    const joinNoProfileBtn = {
      id: 'b-join-2',
      guildId: 'g1',
      user: { id: 'u-no-profile' },
      customId: `evt:join:${eventRow.id}`,
      member: makeMember(),
      client: fakeClient,
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => true,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };
    await routeInteraction(joinNoProfileBtn as never, ctx);
    expect(joinNoProfileBtn.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        components: expect.arrayContaining([expect.any(Object)]),
      }),
    );
    const selectPayload = (joinNoProfileBtn.editReply.mock.calls[0]?.[0] as {
      components: Array<{ toJSON: () => { components: Array<{ custom_id: string; options: Array<{ value: string }> }> } }>;
    });
    const menuJson = selectPayload.components[0]!.toJSON().components[0]!;
    expect(menuJson.custom_id).toBe(`evt:quickclass:${eventRow.id}:CONFIRMED`);
    expect(menuJson.options.map((o) => o.value)).toEqual([
      'cls-thiet-y',
      'cls-than-tuong',
      'cls-to-van',
    ]);

    // 3. Submit quickclass select for u-no-profile
    const selectSubmit = {
      id: 'sel-qc-1',
      guildId: 'g1',
      user: { id: 'u-no-profile' },
      customId: `evt:quickclass:${eventRow.id}:CONFIRMED`,
      values: ['cls-thiet-y'],
      member: makeMember(),
      client: fakeClient,
      replied: false,
      deferred: false,
      ephemeral: true,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => true,
      isModalSubmit: () => false,
      isMessageComponent: () => true,
      deferUpdate: vi.fn(async function (this: { deferred: boolean }) {
        this.deferred = true;
      }),
      editReply: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };
    await routeInteraction(selectSubmit as never, ctx);
    expect(state.signupRows.find((r) => r.discordUserId === 'u-no-profile')).toMatchObject({
      classId: 'cls-thiet-y',
      status: 'CONFIRMED',
    });

    // 4. evt:bench -> sets BENCH, then evt:class + KEEP_OR_CONFIRM preserves BENCH!
    const benchBtn = {
      id: 'b-bench-1',
      guildId: 'g1',
      user: { id: 'u-no-profile' },
      customId: `evt:bench:${eventRow.id}`,
      member: makeMember(),
      client: fakeClient,
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => true,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };
    await routeInteraction(benchBtn as never, ctx);
    expect(state.signupRows.find((r) => r.discordUserId === 'u-no-profile')?.status).toBe('BENCH');

    const classBtn = {
      ...benchBtn,
      id: 'b-class-1',
      customId: `evt:class:${eventRow.id}`,
      deferred: false,
      ephemeral: null as boolean | null,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
    };
    await routeInteraction(classBtn as never, ctx);
    const classMenuPayload = classBtn.editReply.mock.calls[0]?.[0] as {
      components: Array<{ toJSON: () => { components: Array<{ custom_id: string }> } }>;
    };
    expect(classMenuPayload.components[0]!.toJSON().components[0]!.custom_id).toBe(
      `evt:quickclass:${eventRow.id}:KEEP_OR_CONFIRM`,
    );

    const keepClassSelect = {
      ...selectSubmit,
      id: 'sel-qc-2',
      customId: `evt:quickclass:${eventRow.id}:KEEP_OR_CONFIRM`,
      values: ['cls-than-tuong'],
      deferred: false,
    };
    await routeInteraction(keepClassSelect as never, ctx);
    expect(state.signupRows.find((r) => r.discordUserId === 'u-no-profile')).toMatchObject({
      classId: 'cls-than-tuong',
      status: 'BENCH',
    });

    // 4b. evt:late -> sets TENTATIVE
    const lateBtn = {
      ...benchBtn,
      id: 'b-late-1',
      customId: `evt:late:${eventRow.id}`,
      deferred: false,
      ephemeral: null as boolean | null,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
    };
    await routeInteraction(lateBtn as never, ctx);
    expect(state.signupRows.find((r) => r.discordUserId === 'u-no-profile')?.status).toBe(
      'TENTATIVE',
    );

    // 5. evt:absent -> MUST call showModal IMMEDIATELY without deferReply/deferUpdate
    const absentBtn = {
      id: 'b-absent-1',
      guildId: 'g1',
      user: { id: 'u-no-profile' },
      customId: `evt:absent:${eventRow.id}`,
      member: makeMember(),
      client: fakeClient,
      replied: false,
      deferred: false,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => true,
      showModal: vi.fn(async function (this: { replied: boolean }) {
        this.replied = true;
      }),
      deferReply: vi.fn(),
      deferUpdate: vi.fn(),
      reply: vi.fn(),
    };
    await routeInteraction(absentBtn as never, ctx);
    expect(absentBtn.deferReply).not.toHaveBeenCalled();
    expect(absentBtn.deferUpdate).not.toHaveBeenCalled();
    expect(absentBtn.showModal).toHaveBeenCalledTimes(1);
    const modalJson = (absentBtn.showModal.mock.calls[0]?.[0] as { toJSON: () => { custom_id: string } }).toJSON();
    expect(modalJson.custom_id).toBe(`evt:absentmodal:${eventRow.id}`);

    // 6. Submit absent modal -> updates status ABSENT and note
    const absentModalSubmit = {
      id: 'mod-absent-1',
      guildId: 'g1',
      user: { id: 'u-no-profile' },
      customId: `evt:absentmodal:${eventRow.id}`,
      member: makeMember(),
      client: fakeClient,
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => true,
      isMessageComponent: () => false,
      fields: {
        getTextInputValue: vi.fn(() => 'Bận tăng ca đột xuất'),
      },
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };
    await routeInteraction(absentModalSubmit as never, ctx);
    expect(state.signupRows.find((r) => r.discordUserId === 'u-no-profile')).toMatchObject({
      status: 'ABSENT',
      note: 'Bận tăng ca đột xuất',
    });

    // 7. Reject signup when event is LOCKED
    state.eventRows[0]!.status = 'LOCKED';
    const lockedJoinBtn = {
      ...joinProfileBtn,
      id: 'b-join-locked',
      user: { id: 'u-locked-try' },
      deferred: false,
      ephemeral: null as boolean | null,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
    };
    await routeInteraction(lockedJoinBtn as never, ctx);
    expect(lockedJoinBtn.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringMatching(/khóa sổ/i),
      }),
    );
    expect(state.signupRows.some((r) => r.discordUserId === 'u-locked-try')).toBe(false);
  });

  it('wires /event and all 5-button, quickclass select, and absent modal handlers into createCommandRegistry()', () => {
    const registry = createCommandRegistry();
    expect([...registry.commands.keys()]).toEqual([
      'setup',
      'profile',
      'class',
      'debug',
      'event',
      'team',
      'points',
      'export',
      'stats',
      'overview',
      'help',
    ]);
    expect(registry.buttonHandlers.map((h) => h.prefix)).toEqual([
      'evt:join:',
      'evt:class:',
      'evt:bench:',
      'evt:late:',
      'evt:absent:',
      'evt:noshow-confirm:',
    ]);
    expect(registry.selectHandlers.map((h) => h.prefix)).toEqual(['evt:quickclass:', 'help:']);
    expect(registry.modalHandlers.map((h) => h.prefix)).toEqual(['evt:absentmodal:']);
  });

  it('shows available slots, full and overflow states without implying closed events are open', () => {
    const event = makeEventRow({ maxPlayers: 2 });
    const member = { status: 'CONFIRMED', classEmoji: '🌸', discordUserId: 'u1', signedAt: new Date() } as const;
    for (const [count, label] of [[0, 'Còn 2 chỗ'], [2, 'Đủ đội hình'], [3, 'Vượt 1 chỗ']] as const) {
      const signups = Array(count).fill(member);
      const card = renderEventRosterEmbeds({ event, classes: [], signups })[0].toJSON();
      expect(card.description).toContain(label);
      expect(card.author?.name).toContain('Đang mở');
    }
    const locked = renderEventRosterEmbeds({ event: { ...event, status: 'LOCKED' }, classes: [], signups: [] })[0].toJSON();
    expect(locked.author?.name).toContain('Đã khóa');
    expect(locked.description).not.toContain('Còn 2 chỗ');
  });

  it('enforces /event RBAC and executes create, list, lock, result, pin-sheet, and remind', async () => {
    const { ctx, state, sheetsSync } = makeRosterContext();

    const channelSend = vi.fn(async () => ({ id: 'posted-msg-1', channelId: 'ch-event-1' }));
    const editPostedMessage = vi.fn(async () => undefined);
    const fakeGuild = {
      name: 'Nghịch Thủy Hàn',
      ownerId: 'owner-999',
      channels: {
        fetch: vi.fn(async () => ({
          id: 'ch-event-1',
          isTextBased: () => true,
          send: channelSend,
          messages: { fetch: vi.fn(async () => ({ edit: editPostedMessage })) },
        })),
      },
      members: {
        cache: new Map([
          ['u-signed', { id: 'u-signed', user: { bot: false }, roles: { cache: new Map([['member-role', { id: 'member-role' }]]) } }],
          ['u-unsigned', { id: 'u-unsigned', user: { bot: false }, roles: { cache: new Map([['member-role', { id: 'member-role' }]]) } }],
        ]),
        fetch: vi.fn(async () => undefined),
      },
    };
    const fakeClient = {
      channels: {
        fetch: vi.fn(async () => ({
          id: 'ch-event-1',
          isTextBased: () => true,
          send: channelSend,
          messages: { fetch: vi.fn(async () => ({ edit: editPostedMessage })) },
        })),
      },
    };

    const member = makeMember(['member-role']);
    const officer = makeMember(['off-role']);

    // MEMBER blocked from /event create
    const blockedCreate = {
      id: 'evt-cmd-blocked',
      guildId: 'g1',
      guild: fakeGuild,
      user: { id: 'u-member' },
      commandName: 'event',
      member,
      client: fakeClient,
      replied: false,
      deferred: false,
      ephemeral: true,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'create'),
      },
    };
    await routeInteraction(blockedCreate as never, ctx);
    expect(blockedCreate.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );
    expect(state.eventRows).toHaveLength(0);

    // OFFICER /event create
    const createCmd = {
      id: 'evt-cmd-create',
      guildId: 'g1',
      guild: fakeGuild,
      user: { id: 'officer-1' },
      commandName: 'event',
      member: officer,
      client: fakeClient,
      channel: { id: 'ch-event-1', isTextBased: () => true, send: channelSend },
      replied: false,
      deferred: false,
      ephemeral: true,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async function (this: { deferred: boolean }) {
        this.deferred = true;
      }),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'create'),
        getString: vi.fn((name: string) => {
          if (name === 'type') return 'BANG_CHIEN_60';
          if (name === 'title') return 'Bang Chiến Chủ Nhật';
          if (name === 'start_time') return '20/12/2026 20:00';
          if (name === 'opponent') return 'Hắc Long';
          return null;
        }),
        getInteger: vi.fn(() => null),
        getBoolean: vi.fn(() => false),
        getChannel: vi.fn((name: string) =>
          name === 'voice_category' ? { id: 'cat-bc', type: ChannelType.GuildCategory } : null,
        ),
      },
    };
    await routeInteraction(createCmd as never, ctx);
    expect(state.eventRows).toHaveLength(1);
    const createdEvent = state.eventRows[0]!;
    expect(createdEvent).toMatchObject({
      title: 'Bang Chiến Chủ Nhật',
      opponentName: 'Hắc Long',
      maxPlayers: 60,
      partySize: 6,
      channelId: 'ch-event-1',
      messageId: 'posted-msg-1',
      voiceCategoryId: 'cat-bc',
    });
    expect(channelSend).toHaveBeenCalledTimes(1);
    expect(sheetsSync.schedule).toHaveBeenCalledWith('g1', createdEvent.id);

    // MEMBER /event list allowed
    const listCmd = {
      ...createCmd,
      id: 'evt-cmd-list',
      user: { id: 'u-member' },
      member,
      deferred: false,
      editReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'list'),
      },
    };
    await routeInteraction(listCmd as never, ctx);
    expect(listCmd.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );

    // OFFICER /event pin-sheet
    state.eventRows.push(
      makeEventRow({ id: 'old-pinned', pinnedToMainSheet: true }),
    );
    const pinCmd = {
      ...createCmd,
      id: 'evt-cmd-pin',
      deferred: false,
      editReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'pin-sheet'),
        getString: vi.fn(() => createdEvent.id as string),
      },
    };
    await routeInteraction(pinCmd as never, ctx);
    expect(state.eventRows.find((e) => e.id === 'old-pinned')?.pinnedToMainSheet).toBe(false);
    expect(state.eventRows.find((e) => e.id === createdEvent.id)?.pinnedToMainSheet).toBe(true);

    // OFFICER /event autocomplete
    const respondEvents = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'evt-ac-1',
        guildId: 'g1',
        user: { id: 'officer-1' },
        commandName: 'event',
        isChatInputCommand: () => false,
        isAutocomplete: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        options: {
          getFocused: () => ({ name: 'event', value: 'chủ nhật' }),
        },
        respond: respondEvents,
      } as never,
      ctx,
    );
    expect(respondEvents).toHaveBeenCalledWith([
      expect.objectContaining({ value: createdEvent.id }),
    ]);

    // OFFICER /event lock (using 8-char short ID prefix!)
    const lockCmd = {
      ...createCmd,
      id: 'evt-cmd-lock',
      deferred: false,
      editReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'lock'),
        getString: vi.fn(() => (createdEvent.id as string).slice(0, 8)),
        getBoolean: vi.fn(() => false),
      },
    };
    await routeInteraction(lockCmd as never, ctx);
    expect(state.eventRows.find((e) => e.id === createdEvent.id)?.status).toBe('LOCKED');
    expect(editPostedMessage).toHaveBeenCalled();

    // OFFICER /event remind with ping_unsigned: true
    state.signupRows.push({
      id: 'sig-remind-1',
      eventId: createdEvent.id,
      discordUserId: 'u-signed',
      classId: 'cls-to-van',
      status: 'CONFIRMED',
      attendanceStatus: 'PENDING',
      note: null,
      combatPowerSnapshot: 150_000,
      signedAt: new Date(),
      updatedAt: new Date(),
    });
    const remindCmd = {
      ...createCmd,
      id: 'evt-cmd-remind',
      deferred: false,
      editReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'remind'),
        getString: vi.fn(() => createdEvent.id as string),
        getBoolean: vi.fn(() => true),
      },
    };
    await routeInteraction(remindCmd as never, ctx);
    expect(channelSend).toHaveBeenCalledTimes(2);
    const remindPayload = channelSend.mock.calls[1]?.[0] as { content: string };
    expect(remindPayload.content).toContain('<@u-signed>');
    expect(remindPayload.content).toContain('<@u-unsigned>');

    // OFFICER /event result
    const resultCmd = {
      ...createCmd,
      id: 'evt-cmd-result',
      deferred: false,
      editReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'result'),
        getString: vi.fn((name: string) => {
          if (name === 'event') return createdEvent.id as string;
          if (name === 'result') return 'WIN';
          if (name === 'opponent') return 'Hắc Long Bang';
          return null;
        }),
      },
    };
    await routeInteraction(resultCmd as never, ctx);
    expect(state.eventRows.find((e) => e.id === createdEvent.id)).toMatchObject({
      matchResult: 'WIN',
      status: 'COMPLETED',
      opponentName: 'Hắc Long Bang',
    });
  });

  it('caps allowedMentions.users at <= 100 per chunk derived from chunk mentions when /event remind exceeds 100 users', async () => {
    const eventRow = makeEventRow();
    const signedIds = Array.from({ length: 65 }, (_, i) => `100000000000000${String(i).padStart(3, '0')}`);
    const unsignedIds = Array.from({ length: 55 }, (_, i) => `200000000000000${String(i).padStart(3, '0')}`);

    const { ctx } = makeRosterContext({
      eventRows: [{ ...eventRow }],
      signupRows: signedIds.map((id, i) => ({
        id: `sig-${i}`,
        eventId: eventRow.id,
        discordUserId: id,
        classId: 'cls-to-van',
        status: 'CONFIRMED',
        attendanceStatus: 'PENDING',
        note: null,
        combatPowerSnapshot: 150_000,
        signedAt: new Date(1_700_000_000_000 + i),
        updatedAt: new Date(1_700_000_000_000 + i),
      })),
    });

    const memberCache = new Map(
      [...signedIds, ...unsignedIds].map((id) => [
        id,
        {
          id,
          user: { bot: false },
          roles: { cache: new Map([['member-role', { id: 'member-role' }]]) },
        },
      ]),
    );
    const channelSend = vi.fn(async () => ({ id: 'rem-msg', channelId: 'ch-event-1' }));
    const remindCmd = {
      id: 'evt-cmd-remind-120',
      guildId: 'g1',
      guild: {
        name: 'Nghịch Thủy Hàn',
        ownerId: 'owner-999',
        channels: {
          fetch: vi.fn(async () => ({
            id: 'ch-event-1',
            isTextBased: () => true,
            send: channelSend,
          })),
        },
        members: {
          cache: memberCache,
          fetch: vi.fn(async () => undefined),
        },
      },
      user: { id: 'officer-1' },
      commandName: 'event',
      member: makeMember(['off-role']),
      client: { channels: { fetch: vi.fn() } },
      replied: false,
      deferred: false,
      ephemeral: true,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async function (this: { deferred: boolean }) {
        this.deferred = true;
      }),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'remind'),
        getString: vi.fn(() => eventRow.id),
        getBoolean: vi.fn(() => true),
      },
    };

    await routeInteraction(remindCmd as never, ctx);

    expect(channelSend.mock.calls.length).toBeGreaterThanOrEqual(2);
    const allAllowedAcrossChunks = new Set<string>();
    for (const call of channelSend.mock.calls) {
      const payload = call[0] as {
        content: string;
        allowedMentions: { parse: string[]; users: string[] };
      };
      expect(payload.content.length).toBeLessThanOrEqual(2000);
      expect(payload.allowedMentions.parse).toEqual([]);
      expect(payload.allowedMentions.users.length).toBeLessThanOrEqual(100);
      const expectedInChunk = [...payload.content.matchAll(/<@([a-zA-Z0-9_-]+)>/g)].map(
        (m) => m[1]!,
      );
      expect(payload.allowedMentions.users).toEqual([...new Set(expectedInChunk)]);
      for (const id of payload.allowedMentions.users) {
        allAllowedAcrossChunks.add(id);
      }
    }
    expect(allAllowedAcrossChunks.size).toBe(120);
  });

  it('preserves per-event Đổi phái class override across Dự bị, Vào trễ, and Xin vắng modal instead of reverting to profile.primaryClassId', async () => {
    const eventRow = makeEventRow();
    const { ctx, state } = makeRosterContext({
      eventRows: [{ ...eventRow }],
      profileRows: [
        {
          id: 'prof-override',
          guildId: 'g1',
          discordUserId: 'u-override',
          ign: 'ĐổiPháiThủ',
          primaryClassId: 'cls-to-van',
          secondaryClassId: null,
          combatPower: 180_000,
          updatedAt: new Date(),
        },
      ],
    });

    const editMessage = vi.fn(async () => undefined);
    const fakeClient = {
      channels: {
        fetch: vi.fn(async () => ({
          isTextBased: () => true,
          messages: {
            fetch: vi.fn(async () => ({ edit: editMessage })),
          },
        })),
      },
    };

    const baseComponent = {
      guildId: 'g1',
      user: { id: 'u-override' },
      member: makeMember(),
      client: fakeClient,
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isMessageComponent: () => true,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      deferUpdate: vi.fn(async function (this: { deferred: boolean }) {
        this.deferred = true;
      }),
      editReply: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };

    // 1. Join using profile primaryClassId ('cls-to-van')
    await routeInteraction(
      {
        ...baseComponent,
        id: 'ovr-join',
        customId: `evt:join:${eventRow.id}`,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
      } as never,
      ctx,
    );
    expect(state.signupRows[0]).toMatchObject({
      discordUserId: 'u-override',
      classId: 'cls-to-van',
      status: 'CONFIRMED',
    });

    // 2. Override class for this event via Đổi phái -> 'cls-thiet-y'
    await routeInteraction(
      {
        ...baseComponent,
        id: 'ovr-class',
        customId: `evt:quickclass:${eventRow.id}:KEEP_OR_CONFIRM`,
        values: ['cls-thiet-y'],
        ephemeral: true,
        isButton: () => false,
        isStringSelectMenu: () => true,
        isModalSubmit: () => false,
      } as never,
      ctx,
    );
    expect(state.signupRows[0]).toMatchObject({
      classId: 'cls-thiet-y',
      status: 'CONFIRMED',
    });

    // 3. Click Dự bị -> status BENCH, keeps 'cls-thiet-y'
    await routeInteraction(
      {
        ...baseComponent,
        id: 'ovr-bench',
        customId: `evt:bench:${eventRow.id}`,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
      } as never,
      ctx,
    );
    expect(state.signupRows[0]).toMatchObject({
      classId: 'cls-thiet-y',
      status: 'BENCH',
    });

    // 4. Click Vào trễ -> status TENTATIVE, keeps 'cls-thiet-y'
    await routeInteraction(
      {
        ...baseComponent,
        id: 'ovr-late',
        customId: `evt:late:${eventRow.id}`,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
      } as never,
      ctx,
    );
    expect(state.signupRows[0]).toMatchObject({
      classId: 'cls-thiet-y',
      status: 'TENTATIVE',
    });

    // 5. Submit Xin vắng modal -> status ABSENT, keeps 'cls-thiet-y'
    await routeInteraction(
      {
        ...baseComponent,
        id: 'ovr-absent',
        customId: `evt:absentmodal:${eventRow.id}`,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => true,
        isMessageComponent: () => false,
        fields: { getTextInputValue: vi.fn(() => 'Bận đột xuất') },
      } as never,
      ctx,
    );
    expect(state.signupRows[0]).toMatchObject({
      classId: 'cls-thiet-y',
      status: 'ABSENT',
      note: 'Bận đột xuất',
    });
  });
});
