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
  guildPointLedger,
  guilds,
  memberProfiles,
  type EventRow,
} from '@nth/db';
import { createLogger, loadEnv, type AppEnv, type PointRules } from '@nth/shared';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';
import { createCommandRegistry } from '../src/commands/index.js';
import { routeInteraction } from '../src/events/interactionCreate.js';
import {
  adjustMemberPoints,
  applyNoShowPenalties,
  collectEventVoiceMembers,
  executeVoiceCheckin,
  getMemberPointHistory,
  getSeasonLeaderboard,
  rolloverSeason,
  updateGuildPointRules,
} from '../src/services/points.service.js';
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

const DEFAULT_RULES: PointRules = {
  bangChien: 10,
  scrim: 5,
  bench: 5,
  excused: 0,
  noShow: -5,
};

function makeEventRow(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: 'evt-points-1',
    guildId: 'g1',
    eventType: 'BANG_CHIEN_60',
    title: 'Bang Chiến Thứ 7',
    description: null,
    opponentName: 'Thiên Long',
    matchResult: 'PENDING',
    startAt: new Date('2026-12-20T13:00:00.000Z'),
    maxPlayers: 60,
    partySize: 6,
    channelId: 'ch-event-1',
    messageId: 'msg-event-1',
    voiceChannelIds: [],
    voiceCategoryId: null,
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

interface MockPointsDbState {
  guildRows: Array<Record<string, unknown>>;
  classRows: Array<Record<string, unknown>>;
  profileRows: Array<Record<string, unknown>>;
  eventRows: Array<Record<string, unknown>>;
  signupRows: Array<Record<string, unknown>>;
  ledgerRows: Array<Record<string, unknown>>;
}

function makeMockPointsDb(initial: Partial<MockPointsDbState> = {}) {
  let seq = 1;
  const forCalls: Array<{ table: unknown; mode: string | undefined }> = [];
  let state: MockPointsDbState = {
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
        pointRules: { ...DEFAULT_RULES },
        googleSheetId: null,
        sheetSyncEnabled: false,
      },
    ],
    classRows: initial.classRows ?? [],
    profileRows: initial.profileRows ?? [],
    eventRows: initial.eventRows ?? [],
    signupRows: initial.signupRows ?? [],
    ledgerRows: initial.ledgerRows ?? [],
  };

  function getRowsForTable(table: unknown): Array<Record<string, unknown>> {
    if (table === guilds) return state.guildRows;
    if (table === gameClasses) return state.classRows;
    if (table === memberProfiles) return state.profileRows;
    if (table === events) return state.eventRows;
    if (table === eventSignups) return state.signupRows;
    if (table === guildPointLedger) return state.ledgerRows;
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
    const isComparison = (op: string) =>
      chunks.some(
        (c) =>
          c !== null &&
          typeof c === 'object' &&
          'value' in c &&
          Array.isArray((c as { value: unknown }).value) &&
          (c as { value: unknown[] }).value[0] === op,
      );

    if (isComparison(' = ')) {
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

        const sortRows = (list: Array<Record<string, unknown>>, orderSpec?: unknown) => {
          const copy = [...list];
          if (table === guildPointLedger) {
            const firstOrder = Array.isArray(orderSpec) ? orderSpec[0] : orderSpec;
            const chunks =
              firstOrder && typeof firstOrder === 'object' && 'queryChunks' in firstOrder
                ? (firstOrder as { queryChunks: unknown[] }).queryChunks
                : [];
            const descOrder = chunks.some(
              (c) =>
                c !== null &&
                typeof c === 'object' &&
                'value' in c &&
                Array.isArray((c as { value: unknown }).value) &&
                String((c as { value: unknown[] }).value[0]).toLowerCase().includes('desc'),
            );
            copy.sort((a, b) => {
              const ta = new Date((a.createdAt as Date | string | undefined) ?? 0).getTime();
              const tb = new Date((b.createdAt as Date | string | undefined) ?? 0).getTime();
              return descOrder ? tb - ta : ta - tb;
            });
          } else if (table === events) {
            copy.sort(
              (a, b) =>
                new Date((a.startAt as Date | string | undefined) ?? 0).getTime() -
                new Date((b.startAt as Date | string | undefined) ?? 0).getTime(),
            );
          }
          return copy;
        };

        const makeQueryResult = (filtered: Array<Record<string, unknown>>) => {
          const promise = Promise.resolve(filtered) as Promise<typeof filtered> & {
            limit: (n: number) => Promise<typeof filtered>;
            for: (mode?: string) => Promise<typeof filtered>;
            orderBy: (...args: unknown[]) => Promise<typeof filtered> & {
              limit: (n: number) => Promise<typeof filtered>;
            };
          };
          promise.limit = vi.fn(async (n: number) => filtered.slice(0, n));
          promise.for = vi.fn(async (mode?: string) => {
            forCalls.push({ table, mode });
            return filtered;
          });
          promise.orderBy = vi.fn((...orderArgs: unknown[]) => {
            const sorted = sortRows(filtered, orderArgs);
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
            makeQueryResult(rows.filter((row) => matchesWhereExpr(colMap, row, whereExpr))),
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
          if (table === eventSignups) {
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
          } else if (table === guildPointLedger) {
            for (const item of items) {
              const row: Record<string, unknown> = {
                id: item.id ?? `led-uuid-${seq++}`,
                eventId: null,
                reason: null,
                createdAt: new Date(Date.now() + seq),
                ...item,
              };
              state.ledgerRows.push(row);
              out.push(row);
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
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot: MockPointsDbState = {
        guildRows: state.guildRows.map((r) => ({ ...r })),
        classRows: state.classRows.map((r) => ({ ...r })),
        profileRows: state.profileRows.map((r) => ({ ...r })),
        eventRows: state.eventRows.map((r) => ({ ...r })),
        signupRows: state.signupRows.map((r) => ({ ...r })),
        ledgerRows: state.ledgerRows.map((r) => ({ ...r })),
      };
      try {
        return await fn(db);
      } catch (err) {
        state = snapshot;
        throw err;
      }
    }),
  };

  return { db, getState: () => state, getForCalls: () => [...forCalls] };
}

function makeMember(roleIds: string[] = ['member-role'], options: { isAdmin?: boolean } = {}) {
  const roleMap = new Map(roleIds.map((id) => [id, { id }]));
  return {
    roles: { cache: roleMap },
    permissions: {
      has: vi.fn((perm: bigint) => {
        if (perm === PermissionFlagsBits.Administrator) return Boolean(options.isAdmin);
        return false;
      }),
    },
  };
}

function makeContext(initial: Partial<MockPointsDbState> = {}) {
  const { db, getState, getForCalls } = makeMockPointsDb(initial);
  const registry = createCommandRegistry();
  const sheetsSync = {
    schedule: vi.fn(),
    flushNow: vi.fn(async () => undefined),
  };

  const ctx: BotContext = {
    env: makeTestEnv(),
    db: db as never,
    dbPing: async () => 2,
    logger: createLogger('points-test', { writeToFile: false, level: 'debug' }),
    diagnostics: new RuntimeDiagnostics(),
    commands: registry.commands,
    buttonHandlers: registry.buttonHandlers,
    selectHandlers: registry.selectHandlers,
    modalHandlers: registry.modalHandlers,
    sheetsSync,
  };

  return { ctx, db, getState, getForCalls, sheetsSync, registry };
}

function makeSlashInteraction(overrides: Record<string, unknown> = {}) {
  const reply = vi.fn(async () => undefined);
  const deferReply = vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
    this.deferred = true;
    this.ephemeral = true;
  });
  const editReply = vi.fn(async () => undefined);
  const followUp = vi.fn(async () => undefined);

  return {
    id: 'int-pts-1',
    guildId: 'g1',
    guild: {
      name: 'Nghịch Thủy Hàn',
      ownerId: 'owner-999',
      channels: { cache: new Map() },
      voiceStates: { cache: new Map() },
      members: { cache: new Map() },
    },
    user: { id: 'u-caller', tag: 'Caller#0001' },
    member: makeMember(['member-role']),
    replied: false,
    deferred: false,
    ephemeral: true,
    isChatInputCommand: () => true,
    isAutocomplete: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    isMessageComponent: () => false,
    reply,
    deferReply,
    editReply,
    followUp,
    options: {
      getSubcommand: vi.fn(() => 'leaderboard'),
      getString: vi.fn(() => null),
      getInteger: vi.fn(() => null),
      getBoolean: vi.fn(() => null),
      getUser: vi.fn(() => null),
    },
    ...overrides,
  };
}

describe('Points Service, Multi-Room Voice Check-in & /points Command', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('collectEventVoiceMembers scans multiple channels in voiceCategoryId, unions explicit voiceChannelIds, excludes bots, and uses fallbackChannelId when neither is configured', () => {
    const guild = {
      channels: {
        cache: new Map([
          [
            'vc-cat-1',
            {
              id: 'vc-cat-1',
              type: ChannelType.GuildVoice,
              parentId: 'cat-bc',
              members: new Map([
                ['u1', { id: 'u1', user: { id: 'u1', bot: false } }],
                ['bot-1', { id: 'bot-1', user: { id: 'bot-1', bot: true } }],
              ]),
            },
          ],
          [
            'stage-cat-2',
            {
              id: 'stage-cat-2',
              type: ChannelType.GuildStageVoice,
              parentId: 'cat-bc',
              members: new Map([
                ['u2', { id: 'u2', user: { id: 'u2', bot: false } }],
                ['u1', { id: 'u1', user: { id: 'u1', bot: false } }],
              ]),
            },
          ],
          [
            'text-cat-3',
            {
              id: 'text-cat-3',
              type: ChannelType.GuildText,
              parentId: 'cat-bc',
              members: new Map([['u-text', { id: 'u-text', user: { id: 'u-text', bot: false } }]]),
            },
          ],
          [
            'vc-explicit',
            {
              id: 'vc-explicit',
              type: ChannelType.GuildVoice,
              parentId: 'other-cat',
              members: new Map([
                ['u3', { id: 'u3', user: { id: 'u3', bot: false } }],
                ['bot-2', { id: 'bot-2', user: { id: 'bot-2', bot: true } }],
              ]),
            },
          ],
          [
            'vc-fallback',
            {
              id: 'vc-fallback',
              type: ChannelType.GuildVoice,
              parentId: 'other-cat',
              members: new Map([
                ['u-fb-1', { id: 'u-fb-1', user: { id: 'u-fb-1', bot: false } }],
                ['bot-fb', { id: 'bot-fb', user: { id: 'bot-fb', bot: true } }],
              ]),
            },
          ],
        ]),
      },
    };

    const multiRoomMembers = collectEventVoiceMembers(
      guild,
      { voiceChannelIds: ['vc-explicit'], voiceCategoryId: 'cat-bc' },
      'vc-fallback',
    );
    expect([...multiRoomMembers].sort()).toEqual(['u1', 'u2', 'u3']);

    // Configured empty room should NOT fall back to vc-fallback
    const configuredEmpty = collectEventVoiceMembers(
      guild,
      { voiceChannelIds: ['vc-missing'], voiceCategoryId: null },
      'vc-fallback',
    );
    expect([...configuredEmpty]).toEqual([]);

    // Neither configured -> scans fallbackChannelId
    const fallbackMembers = collectEventVoiceMembers(
      guild,
      { voiceChannelIds: [], voiceCategoryId: null },
      'vc-fallback',
    );
    expect([...fallbackMembers]).toEqual(['u-fb-1']);
  });

  it('executeVoiceCheckin awards points transactionally, marks attendance, and is strictly idempotent on re-run', async () => {
    const event = makeEventRow();
    const { ctx, db, getState } = makeContext({
      eventRows: [{ ...event }],
      signupRows: [
        {
          id: 's1',
          eventId: event.id,
          discordUserId: 'u-confirmed',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 's2',
          eventId: event.id,
          discordUserId: 'u-tentative',
          classId: null,
          status: 'TENTATIVE',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 140_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 's3',
          eventId: event.id,
          discordUserId: 'u-bench',
          classId: null,
          status: 'BENCH',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 130_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 's4',
          eventId: event.id,
          discordUserId: 'u-noshow',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 120_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      // Pre-existing BONUS row on this event must NOT block attendance check-in
      ledgerRows: [
        {
          id: 'led-bonus-pre',
          guildId: 'g1',
          discordUserId: 'u-confirmed',
          eventId: event.id,
          seasonKey: '2026-12',
          deltaPoints: 3,
          category: 'BONUS',
          reason: 'MVP',
          grantedBy: 'officer-1',
          createdAt: new Date(),
        },
      ],
    });

    const firstRun = await executeVoiceCheckin(ctx.db, {
      guildId: 'g1',
      eventId: event.id,
      voiceUserIds: new Set(['u-confirmed', 'u-tentative', 'u-bench', 'u-walkin']),
      officerId: 'officer-1',
    });

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(firstRun).toEqual({
      awardedCount: 4,
      walkInCount: 1,
      pendingNoShows: ['u-noshow'],
      skippedDuplicates: 0,
    });

    const stateAfterFirst = getState();
    expect(stateAfterFirst.ledgerRows).toHaveLength(5); // 1 pre-existing BONUS + 4 new check-ins
    expect(
      stateAfterFirst.ledgerRows.find(
        (r) => r.discordUserId === 'u-confirmed' && r.category === 'BANG_CHIEN',
      )?.deltaPoints,
    ).toBe(10);
    expect(
      stateAfterFirst.ledgerRows.find(
        (r) => r.discordUserId === 'u-bench' && r.category === 'BENCH',
      )?.deltaPoints,
    ).toBe(5);
    expect(
      stateAfterFirst.ledgerRows.find(
        (r) => r.discordUserId === 'u-walkin' && r.category === 'BANG_CHIEN',
      )?.deltaPoints,
    ).toBe(10);

    expect(
      stateAfterFirst.signupRows.find((s) => s.discordUserId === 'u-confirmed')?.attendanceStatus,
    ).toBe('PRESENT');
    expect(
      stateAfterFirst.signupRows.find((s) => s.discordUserId === 'u-tentative')?.attendanceStatus,
    ).toBe('LATE');
    expect(
      stateAfterFirst.signupRows.find((s) => s.discordUserId === 'u-walkin'),
    ).toMatchObject({
      status: 'CONFIRMED',
      attendanceStatus: 'PRESENT',
    });

    // Second run with exact same voice members -> strictly idempotent, 0 duplicates
    const secondRun = await executeVoiceCheckin(ctx.db, {
      guildId: 'g1',
      eventId: event.id,
      voiceUserIds: new Set(['u-confirmed', 'u-tentative', 'u-bench', 'u-walkin']),
      officerId: 'officer-1',
    });

    expect(secondRun).toEqual({
      awardedCount: 0,
      walkInCount: 0,
      pendingNoShows: ['u-noshow'],
      skippedDuplicates: 4,
    });
    expect(getState().ledgerRows).toHaveLength(5);

    // Third run when u-noshow arrives late in voice -> only u-noshow awarded
    const thirdRun = await executeVoiceCheckin(ctx.db, {
      guildId: 'g1',
      eventId: event.id,
      voiceUserIds: new Set(['u-confirmed', 'u-noshow']),
      officerId: 'officer-1',
    });
    expect(thirdRun).toEqual({
      awardedCount: 1,
      walkInCount: 0,
      pendingNoShows: [],
      skippedDuplicates: 1,
    });
    expect(getState().ledgerRows).toHaveLength(6);
  });

  it('applyNoShowPenalties penalizes only unverified CONFIRMED signups and skips duplicates idempotently', async () => {
    const event = makeEventRow();
    const { ctx, getState } = makeContext({
      eventRows: [{ ...event }],
      signupRows: [
        {
          id: 's-present',
          eventId: event.id,
          discordUserId: 'u-present',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 's-late',
          eventId: event.id,
          discordUserId: 'u-late',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'LATE',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 's-bench',
          eventId: event.id,
          discordUserId: 'u-bench',
          classId: null,
          status: 'BENCH',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 's-miss-1',
          eventId: event.id,
          discordUserId: 'u-miss-1',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const first = await applyNoShowPenalties(ctx.db, {
      guildId: 'g1',
      eventId: event.id,
      officerId: 'officer-1',
    });
    expect(first).toEqual({ penalizedCount: 1, skippedDuplicates: 0 });
    expect(getState().ledgerRows).toHaveLength(1);
    expect(getState().ledgerRows[0]).toMatchObject({
      discordUserId: 'u-miss-1',
      deltaPoints: -5,
      category: 'NO_SHOW',
      eventId: event.id,
    });
    expect(
      getState().signupRows.find((s) => s.discordUserId === 'u-miss-1')?.attendanceStatus,
    ).toBe('NO_SHOW');

    const second = await applyNoShowPenalties(ctx.db, {
      guildId: 'g1',
      eventId: event.id,
      officerId: 'officer-1',
    });
    expect(second).toEqual({ penalizedCount: 0, skippedDuplicates: 1 });
    expect(getState().ledgerRows).toHaveLength(1);
  });

  it('evt:noshow-confirm: button rejects MEMBER clicks with MessageFlags.Ephemeral and permits OFFICER clicks', async () => {
    const event = makeEventRow();
    const { ctx, getState, sheetsSync } = makeContext({
      eventRows: [{ ...event }],
      signupRows: [
        {
          id: 's-miss',
          eventId: event.id,
          discordUserId: 'u-miss',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const memberBtn = {
      id: 'btn-noshow-member',
      guildId: 'g1',
      guild: { ownerId: 'owner-999' },
      user: { id: 'u-member' },
      customId: `evt:noshow-confirm:${event.id}`,
      member: makeMember(['member-role']),
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => true,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };

    await routeInteraction(memberBtn as never, ctx);
    expect(memberBtn.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );
    expect(memberBtn.deferReply).not.toHaveBeenCalled();
    expect(getState().ledgerRows).toHaveLength(0);
    expect(sheetsSync.schedule).not.toHaveBeenCalled();

    const officerBtn = {
      ...memberBtn,
      id: 'btn-noshow-officer',
      user: { id: 'officer-1' },
      member: makeMember(['off-role']),
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };

    await routeInteraction(officerBtn as never, ctx);
    expect(officerBtn.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(getState().ledgerRows).toHaveLength(1);
    expect(getState().ledgerRows[0]).toMatchObject({
      discordUserId: 'u-miss',
      category: 'NO_SHOW',
      deltaPoints: -5,
    });
    expect(sheetsSync.schedule).toHaveBeenCalledWith('g1', event.id);
    expect(officerBtn.editReply).toHaveBeenCalledTimes(1);
  });

  it('/event checkin-voice executes multi-room check-in, schedules Sheets sync, and attaches evt:noshow-confirm button when pendingNoShows > 0', async () => {
    const event = makeEventRow({
      voiceChannelIds: ['vc-main'],
      voiceCategoryId: 'cat-bc',
    });
    const { ctx, getState, sheetsSync } = makeContext({
      eventRows: [{ ...event }],
      signupRows: [
        {
          id: 's1',
          eventId: event.id,
          discordUserId: 'u-in-voice',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 160_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 's2',
          eventId: event.id,
          discordUserId: 'u-absent-noshow',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const guild = {
      name: 'Nghịch Thủy Hàn',
      ownerId: 'owner-999',
      channels: {
        cache: new Map([
          [
            'vc-main',
            {
              id: 'vc-main',
              type: ChannelType.GuildVoice,
              parentId: 'other',
              members: new Map([['u-in-voice', { id: 'u-in-voice', user: { bot: false } }]]),
            },
          ],
          [
            'vc-cat-room',
            {
              id: 'vc-cat-room',
              type: ChannelType.GuildVoice,
              parentId: 'cat-bc',
              members: new Map([['u-walkin-2', { id: 'u-walkin-2', user: { bot: false } }]]),
            },
          ],
        ]),
      },
      voiceStates: { cache: new Map() },
      members: { cache: new Map() },
    };

    const checkinCmd = makeSlashInteraction({
      id: 'cmd-checkin-1',
      commandName: 'event',
      guild,
      user: { id: 'officer-1' },
      member: makeMember(['off-role']),
      options: {
        getSubcommand: vi.fn(() => 'checkin-voice'),
        getString: vi.fn((name: string) => (name === 'event_id' ? event.id : null)),
      },
    });

    await routeInteraction(checkinCmd as never, ctx);

    expect(checkinCmd.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(sheetsSync.schedule).toHaveBeenCalledWith('g1', event.id);
    expect(getState().ledgerRows).toHaveLength(2);

    const replyArg = (checkinCmd.editReply.mock.calls[0]?.[0] ?? {}) as {
      embeds?: Array<{ toJSON: () => Record<string, unknown> }>;
      components?: Array<{ toJSON: () => { components: Array<{ custom_id: string; label: string; style: number }> } }>;
    };
    expect(replyArg.embeds).toHaveLength(1);
    expect(replyArg.components).toHaveLength(1);
    const btnJson = replyArg.components![0]!.toJSON().components[0]!;
    expect(btnJson.custom_id).toBe(`evt:noshow-confirm:${event.id}`);
    expect(btnJson.label).toBe('Xác nhận trừ điểm người vắng');
    expect(btnJson.style).toBe(ButtonStyle.Danger);
  });

  it('adjustMemberPoints, getSeasonLeaderboard, rolloverSeason, and /points RBAC + subcommands work end-to-end', async () => {
    const { ctx, getState, sheetsSync, registry } = makeContext({
      profileRows: [
        {
          id: 'p1',
          guildId: 'g1',
          discordUserId: 'u-alice',
          ign: 'Alice',
          primaryClassId: null,
          secondaryClassId: null,
          combatPower: 200_000,
          updatedAt: new Date(),
        },
        {
          id: 'p2',
          guildId: 'g1',
          discordUserId: 'u-bob',
          ign: 'Bob',
          primaryClassId: null,
          secondaryClassId: null,
          combatPower: 180_000,
          updatedAt: new Date(),
        },
      ],
      ledgerRows: [
        {
          id: 'l1',
          guildId: 'g1',
          discordUserId: 'u-alice',
          eventId: null,
          seasonKey: '2026-12',
          deltaPoints: 20,
          category: 'BANG_CHIEN',
          reason: 'BC',
          grantedBy: 'off-1',
          createdAt: new Date('2026-12-10T10:00:00Z'),
        },
        {
          id: 'l2',
          guildId: 'g1',
          discordUserId: 'u-bob',
          eventId: null,
          seasonKey: '2026-12',
          deltaPoints: 10,
          category: 'BANG_CHIEN',
          reason: 'BC',
          grantedBy: 'off-1',
          createdAt: new Date('2026-12-10T11:00:00Z'),
        },
      ],
    });

    expect(registry.commands.has('points')).toBe(true);

    // Dual-metric check on REDEEM + BONUS
    const redeemRes = await adjustMemberPoints(ctx.db, {
      guildId: 'g1',
      discordUserId: 'u-alice',
      deltaPoints: 12,
      category: 'REDEEM',
      reason: 'Đổi rương quà',
      grantedBy: 'off-1',
    });
    expect(redeemRes).toEqual({
      seasonKey: '2026-12',
      newEarnedPoints: 20, // REDEEM excluded from earnedPoints
      newSpendablePoints: 8,
    });

    await expect(
      adjustMemberPoints(ctx.db, {
        guildId: 'g1',
        discordUserId: 'u-alice',
        deltaPoints: 0,
        category: 'BONUS',
        reason: 'Zero invalid',
        grantedBy: 'off-1',
      }),
    ).rejects.toThrow();

    const board = await getSeasonLeaderboard(ctx.db, 'g1');
    expect(board.map((r) => ({ id: r.discordUserId, earned: r.earnedPoints, spend: r.spendablePoints }))).toEqual([
      { id: 'u-alice', earned: 20, spend: 8 },
      { id: 'u-bob', earned: 10, spend: 10 },
    ]);

    // RBAC checks via routeInteraction:
    // 1. MEMBER blocked on adjust, rules, new-season
    for (const sub of ['adjust', 'rules', 'new-season'] as const) {
      const blocked = makeSlashInteraction({
        id: `pts-block-${sub}`,
        commandName: 'points',
        member: makeMember(['member-role']),
        options: { getSubcommand: vi.fn(() => sub) },
      });
      await routeInteraction(blocked as never, ctx);
      expect(blocked.reply).toHaveBeenCalledWith(
        expect.objectContaining({ flags: MessageFlags.Ephemeral }),
      );
      expect(blocked.deferReply).not.toHaveBeenCalled();
    }

    // 2. OFFICER blocked on rules and new-season, allowed on adjust
    for (const sub of ['rules', 'new-season'] as const) {
      const blockedOff = makeSlashInteraction({
        id: `pts-off-block-${sub}`,
        commandName: 'points',
        member: makeMember(['off-role']),
        options: { getSubcommand: vi.fn(() => sub) },
      });
      await routeInteraction(blockedOff as never, ctx);
      expect(blockedOff.reply).toHaveBeenCalledWith(
        expect.objectContaining({ flags: MessageFlags.Ephemeral }),
      );
    }

    const adjustCmd = makeSlashInteraction({
      id: 'pts-adjust-ok',
      commandName: 'points',
      user: { id: 'off-1' },
      member: makeMember(['off-role']),
      options: {
        getSubcommand: vi.fn(() => 'adjust'),
        getUser: vi.fn(() => ({ id: 'u-bob' })),
        getInteger: vi.fn(() => 5),
        getString: vi.fn((name: string) => {
          if (name === 'type') return 'BONUS';
          if (name === 'reason') return 'Hỗ trợ kéo tân thủ';
          return null;
        }),
      },
    });
    await routeInteraction(adjustCmd as never, ctx);
    expect(adjustCmd.editReply).toHaveBeenCalledTimes(1);
    expect(sheetsSync.schedule).toHaveBeenCalledWith('g1');

    // 3. MEMBER allowed on leaderboard & history
    const lbCmd = makeSlashInteraction({
      id: 'pts-lb',
      commandName: 'points',
      member: makeMember(['member-role']),
      options: {
        getSubcommand: vi.fn(() => 'leaderboard'),
        getString: vi.fn(() => null),
      },
    });
    await routeInteraction(lbCmd as never, ctx);
    expect(lbCmd.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );

    const histCmd = makeSlashInteraction({
      id: 'pts-hist',
      commandName: 'points',
      user: { id: 'u-alice' },
      member: makeMember(['member-role']),
      options: {
        getSubcommand: vi.fn(() => 'history'),
        getUser: vi.fn(() => null),
      },
    });
    await routeInteraction(histCmd as never, ctx);
    expect(histCmd.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );

    // 4. GUILD_MASTER allowed on rules & new-season
    const rulesCmd = makeSlashInteraction({
      id: 'pts-rules',
      commandName: 'points',
      user: { id: 'gm-1' },
      member: makeMember(['gm-role']),
      options: {
        getSubcommand: vi.fn(() => 'rules'),
        getInteger: vi.fn((name: string) => {
          if (name === 'bang_chien') return 15;
          if (name === 'no_show') return -10;
          return null;
        }),
      },
    });
    await routeInteraction(rulesCmd as never, ctx);
    expect(getState().guildRows[0]?.pointRules).toMatchObject({
      bangChien: 15,
      noShow: -10,
      scrim: 5,
    });

    const newSeasonCmd = makeSlashInteraction({
      id: 'pts-season',
      commandName: 'points',
      user: { id: 'gm-1' },
      member: makeMember(['gm-role']),
      options: {
        getSubcommand: vi.fn(() => 'new-season'),
        getString: vi.fn(() => '2027-01'),
        getBoolean: vi.fn(() => false),
      },
    });
    await routeInteraction(newSeasonCmd as never, ctx);
    expect(getState().guildRows[0]?.activeSeasonKey).toBe('2027-01');
    const carryOvers = getState().ledgerRows.filter(
      (r) => r.seasonKey === '2027-01' && r.category === 'CARRY_OVER',
    );
    expect(carryOvers).toHaveLength(2);
    expect(carryOvers.find((c) => c.discordUserId === 'u-alice')?.deltaPoints).toBe(8);
    expect(carryOvers.find((c) => c.discordUserId === 'u-bob')?.deltaPoints).toBe(15);

    // Also test rolloverSeason with resetBalance: true directly
    const resetRes = await rolloverSeason(ctx.db, {
      guildId: 'g1',
      newSeasonKey: '2027-02',
      resetBalance: true,
      guildMasterId: 'gm-1',
    });
    expect(resetRes).toEqual({
      previousSeason: '2027-01',
      newSeason: '2027-02',
      carriedUsers: 0,
    });
    expect(
      getState().ledgerRows.filter((r) => r.seasonKey === '2027-02' && r.category === 'CARRY_OVER'),
    ).toHaveLength(0);
  });

  it('/event checkin-voice falls back to caller voice channel when event has no rooms configured and omits No-Show button when pendingNoShows is empty', async () => {
    const event = makeEventRow({ voiceChannelIds: [], voiceCategoryId: null });
    const { ctx, getState, sheetsSync } = makeContext({
      eventRows: [{ ...event }],
      signupRows: [],
    });

    const guild = {
      name: 'Nghịch Thủy Hàn',
      ownerId: 'owner-999',
      channels: {
        cache: new Map([
          [
            'vc-caller-room',
            {
              id: 'vc-caller-room',
              type: ChannelType.GuildVoice,
              parentId: null,
              members: new Map([
                ['officer-1', { id: 'officer-1', user: { id: 'officer-1', bot: false } }],
                ['u-walkin-fb', { id: 'u-walkin-fb', user: { id: 'u-walkin-fb', bot: false } }],
              ]),
            },
          ],
        ]),
      },
      voiceStates: { cache: new Map() },
      members: { cache: new Map() },
    };

    const checkinFallbackCmd = makeSlashInteraction({
      id: 'cmd-checkin-fb',
      commandName: 'event',
      guild,
      user: { id: 'officer-1' },
      member: {
        ...makeMember(['off-role']),
        voice: { channelId: 'vc-caller-room' },
      },
      options: {
        getSubcommand: vi.fn(() => 'checkin-voice'),
        getString: vi.fn((name: string) => (name === 'event_id' ? event.id : null)),
      },
    });

    await routeInteraction(checkinFallbackCmd as never, ctx);

    expect(sheetsSync.schedule).toHaveBeenCalledWith('g1', event.id);
    expect(getState().ledgerRows).toHaveLength(2);
    const replyArg = (checkinFallbackCmd.editReply.mock.calls[0]?.[0] ?? {}) as {
      components?: unknown[];
    };
    expect(replyArg.components).toEqual([]);
  });

  it('/points history caps displayed entries at last 15 and shows earned/spendable summary', async () => {
    const entries = Array.from({ length: 20 }, (_, idx) => ({
      id: `led-h-${idx}`,
      guildId: 'g1',
      discordUserId: 'u-hist',
      eventId: null,
      seasonKey: '2026-12',
      deltaPoints: 5,
      category: 'SCRIM',
      reason: `Entry_${String(idx + 1).padStart(2, '0')}`,
      grantedBy: 'off-1',
      createdAt: new Date(1_700_000_000_000 + idx * 60_000),
    }));

    const { ctx } = makeContext({ ledgerRows: entries });

    const histCmd = makeSlashInteraction({
      id: 'pts-hist-limit',
      commandName: 'points',
      user: { id: 'u-hist' },
      member: makeMember(['member-role']),
      options: {
        getSubcommand: vi.fn(() => 'history'),
        getUser: vi.fn(() => null),
      },
    });

    await routeInteraction(histCmd as never, ctx);
    expect(histCmd.editReply).toHaveBeenCalledTimes(1);
    const embedJson = (
      histCmd.editReply.mock.calls[0]?.[0] as { embeds: Array<{ toJSON: () => Record<string, unknown> }> }
    ).embeds[0]!.toJSON();
    const serialized = JSON.stringify(embedJson);
    expect(serialized).toContain('100'); // 20 * 5 total earned & spendable
    expect(serialized).toContain('Entry_20');
    expect(serialized).toContain('Entry_06');
    expect(serialized).not.toContain('Entry_05');
  });

  it('acquires FOR UPDATE lock on guilds in adjustMemberPoints, updateGuildPointRules, and rolloverSeason', async () => {
    const { ctx, getForCalls } = makeContext();

    await adjustMemberPoints(ctx.db, {
      guildId: 'g1',
      discordUserId: 'u-lock-1',
      deltaPoints: 5,
      category: 'BONUS',
      reason: 'Lock check',
      grantedBy: 'off-1',
    });
    expect(getForCalls().filter((c) => c.table === guilds && c.mode === 'update')).toHaveLength(1);

    await updateGuildPointRules(ctx.db, 'g1', { bangChien: 12 });
    expect(getForCalls().filter((c) => c.table === guilds && c.mode === 'update')).toHaveLength(2);

    await rolloverSeason(ctx.db, {
      guildId: 'g1',
      newSeasonKey: '2027-03',
      resetBalance: false,
      guildMasterId: 'gm-1',
    });
    expect(getForCalls().filter((c) => c.table === guilds && c.mode === 'update')).toHaveLength(3);

    await getSeasonLeaderboard(ctx.db, 'g1');
    await getMemberPointHistory(ctx.db, 'g1', 'u-lock-1');
    expect(getForCalls().filter((c) => c.table === guilds)).toHaveLength(3);
  });

  it('applyNoShowPenalties rejects CANCELLED events without writing ledger rows', async () => {
    const event = makeEventRow({ status: 'CANCELLED' });
    const { ctx, getState } = makeContext({
      eventRows: [{ ...event }],
      signupRows: [
        {
          id: 's-cancel-1',
          eventId: event.id,
          discordUserId: 'u-miss-cancel',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    await expect(
      applyNoShowPenalties(ctx.db, {
        guildId: 'g1',
        eventId: event.id,
        officerId: 'officer-1',
      }),
    ).rejects.toThrow(/hủy|cancel/i);

    expect(getState().ledgerRows).toHaveLength(0);
    expect(getState().signupRows[0]?.attendanceStatus).toBe('PENDING');
  });

  it('applyNoShowPenalties skips EXCUSED signups while penalizing PENDING CONFIRMED signups', async () => {
    const event = makeEventRow({ status: 'OPEN' });
    const { ctx, getState } = makeContext({
      eventRows: [{ ...event }],
      signupRows: [
        {
          id: 's-excused',
          eventId: event.id,
          discordUserId: 'u-excused',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'EXCUSED',
          note: 'Xin phép vắng',
          combatPowerSnapshot: 160_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 's-pending',
          eventId: event.id,
          discordUserId: 'u-pending-miss',
          classId: null,
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 150_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const result = await applyNoShowPenalties(ctx.db, {
      guildId: 'g1',
      eventId: event.id,
      officerId: 'officer-1',
    });

    expect(result).toEqual({ penalizedCount: 1, skippedDuplicates: 0 });
    expect(getState().ledgerRows).toHaveLength(1);
    expect(getState().ledgerRows[0]).toMatchObject({
      discordUserId: 'u-pending-miss',
      category: 'NO_SHOW',
      deltaPoints: -5,
    });
    expect(
      getState().signupRows.find((s) => s.discordUserId === 'u-excused')?.attendanceStatus,
    ).toBe('EXCUSED');
    expect(
      getState().signupRows.find((s) => s.discordUserId === 'u-pending-miss')?.attendanceStatus,
    ).toBe('NO_SHOW');
  });
});
