import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import {
  events,
  eventSignups,
  eventSquads,
  gameClasses,
  guildPointLedger,
  guilds,
  memberProfiles,
  squadAssignments,
  type EventRow,
  type GameClassRow,
} from '@nth/db';
import { createLogger, loadEnv, type AppEnv } from '@nth/shared';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';
import { createCommandRegistry } from '../src/commands/index.js';
import { routeInteraction } from '../src/events/interactionCreate.js';
import {
  computeGuildHealthSummary,
  renderProgressBar,
} from '../src/services/analytics.service.js';
import {
  computeNextOccurrence,
  findEventsDueForReminder,
  runSchedulerTick,
  startScheduler,
} from '../src/services/scheduler.service.js';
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
  ];
}

function makeEventRow(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: 'evt-1111-2222-3333-444444444444',
    guildId: 'g1',
    eventType: 'BANG_CHIEN_60',
    title: 'Bang Chiến Thứ 7',
    description: null,
    opponentName: 'Thiên Long',
    matchResult: 'PENDING',
    startAt: new Date('2026-12-19T13:00:00.000Z'),
    maxPlayers: 60,
    partySize: 6,
    channelId: 'ch-event-1',
    messageId: 'msg-event-1',
    voiceChannelIds: ['vc-1'],
    voiceCategoryId: null,
    pinnedToMainSheet: false,
    discordScheduledEventId: null,
    status: 'OPEN',
    recurrenceCron: null,
    remindBeforeMins: 60,
    reminderSent: false,
    createdBy: 'officer-1',
    createdAt: new Date('2026-12-10T09:00:00.000Z'),
    ...overrides,
  };
}

interface MockAnalyticsDbState {
  guildRows: Array<Record<string, unknown>>;
  classRows: Array<Record<string, unknown>>;
  profileRows: Array<Record<string, unknown>>;
  eventRows: Array<Record<string, unknown>>;
  signupRows: Array<Record<string, unknown>>;
  squadRows: Array<Record<string, unknown>>;
  assignmentRows: Array<Record<string, unknown>>;
  ledgerRows: Array<Record<string, unknown>>;
}

function makeMockAnalyticsDb(initial: Partial<MockAnalyticsDbState> = {}) {
  let seq = 1;
  const state: MockAnalyticsDbState = {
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
        googleSheetId: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
        sheetSyncEnabled: true,
      },
    ],
    classRows: initial.classRows ?? makeDefaultClasses('g1').map((c) => ({ ...c })),
    profileRows: initial.profileRows ?? [],
    eventRows: initial.eventRows ?? [],
    signupRows: initial.signupRows ?? [],
    squadRows: initial.squadRows ?? [],
    assignmentRows: initial.assignmentRows ?? [],
    ledgerRows: initial.ledgerRows ?? [],
  };

  function getRowsForTable(table: unknown): Array<Record<string, unknown>> {
    if (table === guilds) return state.guildRows;
    if (table === gameClasses) return state.classRows;
    if (table === memberProfiles) return state.profileRows;
    if (table === events) return state.eventRows;
    if (table === eventSignups) return state.signupRows;
    if (table === eventSquads) return state.squadRows;
    if (table === squadAssignments) return state.assignmentRows;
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
      if (!colChunk || !paramChunk) return true;
      const propKey = colMap.get(colChunk.name) ?? colChunk.name;
      return row[propKey] === paramChunk.value;
    }

    const isNotNullExpr = chunks.some(
      (c) =>
        c !== null &&
        typeof c === 'object' &&
        'value' in c &&
        Array.isArray((c as { value: unknown }).value) &&
        (c as { value: unknown[] }).value[0] === ' is not null',
    );

    if (isNotNullExpr) {
      const colChunk = chunks.find(
        (c) => c !== null && typeof c === 'object' && 'name' in c && 'columnType' in c,
      ) as { name: string } | undefined;
      if (!colChunk) return true;
      const propKey = colMap.get(colChunk.name) ?? colChunk.name;
      return row[propKey] !== null && row[propKey] !== undefined;
    }

    const nested = chunks.filter(
      (c) => c !== null && typeof c === 'object' && 'queryChunks' in c,
    );
    if (nested.length === 0) return true;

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
        const makeResult = (filtered: Array<Record<string, unknown>>) => {
          const promise = Promise.resolve(filtered) as Promise<typeof filtered> & {
            limit: (n: number) => Promise<typeof filtered>;
            orderBy: () => Promise<typeof filtered> & {
              limit: (n: number) => Promise<typeof filtered>;
            };
          };
          promise.limit = vi.fn(async (n: number) => filtered.slice(0, n));
          promise.orderBy = vi.fn(() => {
            const ordered = Promise.resolve([...filtered]) as Promise<typeof filtered> & {
              limit: (n: number) => Promise<typeof filtered>;
            };
            ordered.limit = vi.fn(async (n: number) => filtered.slice(0, n));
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

        const applyInsert = () => {
          if (applied) return appliedRows;
          applied = true;
          const out: Array<Record<string, unknown>> = [];
          if (table === events) {
            for (const item of items) {
              const row: Record<string, unknown> = {
                id: item.id ?? `evt-spawn-${seq++}`,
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
          }
          appliedRows = out;
          return out;
        };

        const chain = Promise.resolve().then(() => applyInsert()) as Promise<
          Array<Record<string, unknown>>
        > & {
          returning: () => Promise<Array<Record<string, unknown>>>;
        };
        chain.returning = vi.fn(async () => applyInsert());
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
      const snapshot: MockAnalyticsDbState = {
        guildRows: state.guildRows.map((r) => ({ ...r })),
        classRows: state.classRows.map((r) => ({ ...r })),
        profileRows: state.profileRows.map((r) => ({ ...r })),
        eventRows: state.eventRows.map((r) => ({ ...r })),
        signupRows: state.signupRows.map((r) => ({ ...r })),
        squadRows: state.squadRows.map((r) => ({ ...r })),
        assignmentRows: state.assignmentRows.map((r) => ({ ...r })),
        ledgerRows: state.ledgerRows.map((r) => ({ ...r })),
      };
      try {
        return await fn(db);
      } catch (err) {
        state.guildRows.splice(0, state.guildRows.length, ...snapshot.guildRows);
        state.classRows.splice(0, state.classRows.length, ...snapshot.classRows);
        state.profileRows.splice(0, state.profileRows.length, ...snapshot.profileRows);
        state.eventRows.splice(0, state.eventRows.length, ...snapshot.eventRows);
        state.signupRows.splice(0, state.signupRows.length, ...snapshot.signupRows);
        state.squadRows.splice(0, state.squadRows.length, ...snapshot.squadRows);
        state.assignmentRows.splice(0, state.assignmentRows.length, ...snapshot.assignmentRows);
        state.ledgerRows.splice(0, state.ledgerRows.length, ...snapshot.ledgerRows);
        throw err;
      }
    }),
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

function makeTestContext(initial: Partial<MockAnalyticsDbState> = {}) {
  const { db, state } = makeMockAnalyticsDb(initial);
  const registry = createCommandRegistry();
  const sheetsSync = {
    schedule: vi.fn(),
    flushNow: vi.fn(async () => undefined),
  };

  const ctx: BotContext = {
    env: makeTestEnv(),
    db: db as never,
    dbPing: async () => 3,
    logger: createLogger('analytics-test', { writeToFile: false, level: 'debug' }),
    diagnostics: new RuntimeDiagnostics(),
    commands: registry.commands,
    buttonHandlers: registry.buttonHandlers,
    selectHandlers: registry.selectHandlers,
    modalHandlers: registry.modalHandlers,
    sheetsSync,
  };

  return { ctx, db, state, sheetsSync, registry };
}

describe('Analytics Service, /stats, /overview & UTC+7 Scheduler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renderProgressBar renders exact Unicode bars and clamps out-of-range inputs', () => {
    expect(renderProgressBar(5, 10, 10)).toBe('█████░░░░░');
    expect(renderProgressBar(0, 10, 10)).toBe('░░░░░░░░░░');
    expect(renderProgressBar(15, 10, 10)).toBe('██████████');
    expect(renderProgressBar(3, 0, 8)).toBe('░░░░░░░░');
  });

  it('computeGuildHealthSummary flags members absent >= 3 consecutive events, computes win rate (2W/1L -> 66.7%), and detects HEALER/TANK shortages', () => {
    const summary = computeGuildHealthSummary({
      completedEvents: [
        { id: 'e1', matchResult: 'WIN', presentUserIds: new Set(['u1', 'u3']) },
        { id: 'e2', matchResult: 'WIN', presentUserIds: new Set(['u1']) },
        { id: 'e3', matchResult: 'LOSS', presentUserIds: new Set(['u1', 'u3']) },
      ],
      members: [
        { userId: 'u1', ign: 'TankerA', roleGroup: 'TANK', className: 'Thiết Y' },
        { userId: 'u2', ign: 'DpsDormant', roleGroup: 'RANGED_DPS', className: 'Thần Tương' },
        { userId: 'u3', ign: 'DpsActive', roleGroup: 'RANGED_DPS', className: 'Thần Tương' },
      ],
    });

    expect(summary.totalActiveMembers).toBe(3);
    expect(summary.winCount).toBe(2);
    expect(summary.lossCount).toBe(1);
    expect(summary.drawCount).toBe(0);
    expect(summary.winRatePct).toBeCloseTo(66.7, 1);
    expect(summary.dormantUserIds).toEqual(['u2']);
    expect(summary.shortageWarnings).toContain('HEALER');
    expect(summary.shortageWarnings).not.toContain('TANK');
    expect(summary.classDistribution[0]).toMatchObject({
      className: 'Thần Tương',
      count: 2,
    });
    expect(summary.recentAttendanceRatePct).toBeCloseTo(55.6, 1);
  });

  it('computeGuildHealthSummary uses last 4 completed events chronologically and emits TANK warning when < 10%', () => {
    const summary = computeGuildHealthSummary({
      completedEvents: [
        {
          id: 'e-newest',
          startAt: new Date('2026-12-19T13:00:00Z'),
          matchResult: 'DRAW',
          presentUserIds: new Set(['u1', 'u2']),
        },
        {
          id: 'e-oldest',
          startAt: new Date('2026-12-01T13:00:00Z'),
          matchResult: 'WIN',
          presentUserIds: new Set(['u1', 'u3']),
        },
        {
          id: 'e-mid-1',
          startAt: new Date('2026-12-05T13:00:00Z'),
          matchResult: 'WIN',
          presentUserIds: new Set(['u1']),
        },
        {
          id: 'e-mid-2',
          startAt: new Date('2026-12-12T13:00:00Z'),
          matchResult: 'LOSS',
          presentUserIds: new Set(['u1']),
        },
      ],
      members: [
        { userId: 'u1', ign: 'Healer1', roleGroup: 'HEALER', className: 'Tố Vấn' },
        { userId: 'u2', ign: 'Healer2', roleGroup: 'HEALER', className: 'Tố Vấn' },
        { userId: 'u3', ign: 'Dormant3', roleGroup: 'RANGED_DPS', className: 'Cửu Linh' },
      ],
    });

    // u3 attended e-oldest (Dec 01) then missed Dec 05, Dec 12, Dec 19 (3 consecutive!)
    expect(summary.dormantUserIds).toEqual(['u3']);
    // 2 healers out of 3 = 66.7% (>= 12%), 0 tanks (< 10%)
    expect(summary.shortageWarnings).toEqual(['TANK']);
    expect(summary.drawCount).toBe(1);
  });

  it('findEventsDueForReminder selects only unreminded OPEN events inside their remindBeforeMins window', () => {
    const now = new Date('2026-12-19T12:10:00.000Z');
    const due = findEventsDueForReminder(
      [
        {
          id: 'e-due',
          status: 'OPEN',
          startAt: new Date('2026-12-19T13:00:00.000Z'),
          remindBeforeMins: 60,
          reminderSent: false,
        },
        {
          id: 'e-sent',
          status: 'OPEN',
          startAt: new Date('2026-12-19T13:00:00.000Z'),
          remindBeforeMins: 60,
          reminderSent: true,
        },
        {
          id: 'e-past',
          status: 'OPEN',
          startAt: new Date('2026-12-19T12:05:00.000Z'),
          remindBeforeMins: 60,
          reminderSent: false,
        },
        {
          id: 'e-future',
          status: 'OPEN',
          startAt: new Date('2026-12-19T15:00:00.000Z'),
          remindBeforeMins: 60,
          reminderSent: false,
        },
        {
          id: 'e-locked',
          status: 'LOCKED',
          startAt: new Date('2026-12-19T12:40:00.000Z'),
          remindBeforeMins: 60,
          reminderSent: false,
        },
      ],
      now,
    );

    expect(due.map((e) => e.id)).toEqual(['e-due']);
  });

  it('runSchedulerTick dispatches reminder atomically once and spawns next weekly Asia/Ho_Chi_Minh occurrence for past recurring events', async () => {
    const now = new Date('2026-12-19T13:10:00.000Z'); // Saturday 20:10 UTC+7
    const dueReminderEvent = makeEventRow({
      id: 'evt-rem-1',
      title: 'Scrim Tối Nay',
      startAt: new Date('2026-12-19T13:40:00.000Z'),
      remindBeforeMins: 60,
      reminderSent: false,
      channelId: 'ch-event-1',
    });
    const pastRecurringEvent = makeEventRow({
      id: 'evt-rec-1',
      title: 'Bang Chiến Thứ 7 Hàng Tuần',
      startAt: new Date('2026-12-19T13:00:00.000Z'), // Saturday 20:00 UTC+7 (10 mins ago)
      remindBeforeMins: 60,
      reminderSent: true,
      recurrenceCron: '0 20 * * 6',
      channelId: 'ch-event-1',
    });

    const { ctx, state, sheetsSync } = makeTestContext({
      eventRows: [{ ...dueReminderEvent }, { ...pastRecurringEvent }],
      signupRows: [
        {
          id: 'sig-1',
          eventId: 'evt-rem-1',
          discordUserId: 'u1',
          classId: 'cls-to-van',
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 180_000,
          signedAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const sendMock = vi.fn(async () => ({ id: 'posted-msg-new', channelId: 'ch-event-1' }));
    const fakeClient = {
      channels: {
        fetch: vi.fn(async () => ({
          id: 'ch-event-1',
          isTextBased: () => true,
          send: sendMock,
        })),
      },
    };

    const first = await runSchedulerTick(ctx, fakeClient as never, now);
    expect(first.remindersSent).toBe(1);
    expect(first.recurringSpawned).toBe(1);
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock.mock.calls[0]?.[0]).toMatchObject({
      allowedMentions: { parse: [], users: ['u1'] },
    });
    expect(state.eventRows.find((e) => e.id === 'evt-rem-1')?.reminderSent).toBe(true);
    expect(state.eventRows.find((e) => e.id === 'evt-rec-1')?.recurrenceCron).toBeNull();

    const spawned = state.eventRows.find(
      (e) => e.id !== 'evt-rem-1' && e.id !== 'evt-rec-1',
    );
    expect(spawned).toBeDefined();
    expect(spawned?.title).toBe('Bang Chiến Thứ 7 Hàng Tuần');
    expect(spawned?.recurrenceCron).toBe('0 20 * * 6');
    expect((spawned?.startAt as Date).toISOString()).toBe('2026-12-26T13:00:00.000Z');
    expect(spawned?.messageId).toBe('posted-msg-new');
    expect(sheetsSync.schedule).toHaveBeenCalledWith('g1', spawned?.id);

    // Running tick again at +1 min must NOT send duplicate reminder or spawn duplicate event
    const second = await runSchedulerTick(
      ctx,
      fakeClient as never,
      new Date(now.getTime() + 60_000),
    );
    expect(second.remindersSent).toBe(0);
    expect(second.recurringSpawned).toBe(0);
    expect(state.eventRows).toHaveLength(3);

    // Next occurrence helper directly matches Asia/Ho_Chi_Minh
    expect(
      computeNextOccurrence('0 20 * * 6', new Date('2026-12-19T13:00:00.000Z'))?.toISOString(),
    ).toBe('2026-12-26T13:00:00.000Z');
  });

  it('startScheduler creates a Cron job in Asia/Ho_Chi_Minh, guards overlapping ticks with a mutex, and stops cleanly', async () => {
    vi.useFakeTimers();
    try {
      const { ctx } = makeTestContext();
      const fakeClient = {
        isReady: () => true,
        channels: { fetch: vi.fn() },
      };

      let resolveFirstTick!: () => void;
      const firstTickGate = new Promise<void>((resolve) => {
        resolveFirstTick = resolve;
      });
      const tickSpy = vi.fn(async () => {
        await firstTickGate;
        return { remindersSent: 0, recurringSpawned: 0 };
      });

      const handle = startScheduler(ctx, fakeClient as never, {
        pattern: '* * * * * *',
        runTick: tickSpy,
      });

      // Advance 1s -> starts tick 1 (blocked on firstTickGate)
      await vi.advanceTimersByTimeAsync(1100);
      expect(tickSpy).toHaveBeenCalledTimes(1);

      // Advance another 1s while tick 1 is still running -> mutex skips overlapping tick 2
      await vi.advanceTimersByTimeAsync(1100);
      expect(tickSpy).toHaveBeenCalledTimes(1);

      resolveFirstTick();
      await Promise.resolve();

      handle.stop();
      await vi.advanceTimersByTimeAsync(2000);
      expect(tickSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('wires /stats and /overview in createCommandRegistry() and executes /stats me, /stats leader, and /overview with strict RBAC', async () => {
    const now = new Date();
    const completed1 = makeEventRow({
      id: 'evt-done-1',
      title: 'Bang Chiến Tuần 1',
      opponentName: 'Hắc Long',
      matchResult: 'WIN',
      status: 'COMPLETED',
      startAt: new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000),
    });
    const completed2 = makeEventRow({
      id: 'evt-done-2',
      title: 'Bang Chiến Tuần 2',
      opponentName: 'Hắc Long',
      matchResult: 'LOSS',
      status: 'COMPLETED',
      startAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
    });
    const completed3 = makeEventRow({
      id: 'evt-done-3',
      title: 'Bang Chiến Tuần 3',
      opponentName: 'Bạch Hổ',
      matchResult: 'WIN',
      status: 'COMPLETED',
      startAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
    });
    const activeEvent = makeEventRow({
      id: 'evt-open-1',
      title: 'Bang Chiến Cuối Tuần',
      opponentName: 'Hắc Long',
      matchResult: 'PENDING',
      status: 'OPEN',
      maxPlayers: 60,
      partySize: 6,
      startAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });

    const { ctx, registry } = makeTestContext({
      profileRows: [
        {
          id: 'p1',
          guildId: 'g1',
          discordUserId: 'u1',
          ign: 'TiểuTố',
          primaryClassId: 'cls-to-van',
          secondaryClassId: null,
          combatPower: 195_000,
          updatedAt: now,
        },
        {
          id: 'p2',
          guildId: 'g1',
          discordUserId: 'u2',
          ign: 'ThầnKiếm',
          primaryClassId: 'cls-than-tuong',
          secondaryClassId: null,
          combatPower: 210_000,
          updatedAt: now,
        },
        {
          id: 'p3',
          guildId: 'g1',
          discordUserId: 'u3',
          ign: 'NgủĐông',
          primaryClassId: 'cls-than-tuong',
          secondaryClassId: null,
          combatPower: 160_000,
          updatedAt: now,
        },
      ],
      eventRows: [completed1, completed2, completed3, activeEvent],
      signupRows: [
        {
          id: 's1',
          eventId: 'evt-done-1',
          discordUserId: 'u1',
          classId: 'cls-to-van',
          status: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          note: null,
          combatPowerSnapshot: 195_000,
          signedAt: now,
          updatedAt: now,
        },
        {
          id: 's2',
          eventId: 'evt-done-2',
          discordUserId: 'u1',
          classId: 'cls-to-van',
          status: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          note: null,
          combatPowerSnapshot: 195_000,
          signedAt: now,
          updatedAt: now,
        },
        {
          id: 's3',
          eventId: 'evt-done-3',
          discordUserId: 'u1',
          classId: 'cls-to-van',
          status: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          note: null,
          combatPowerSnapshot: 195_000,
          signedAt: now,
          updatedAt: now,
        },
        {
          id: 's4',
          eventId: 'evt-open-1',
          discordUserId: 'u1',
          classId: 'cls-to-van',
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 195_000,
          signedAt: now,
          updatedAt: now,
        },
        {
          id: 's5',
          eventId: 'evt-open-1',
          discordUserId: 'u2',
          classId: 'cls-than-tuong',
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 210_000,
          signedAt: now,
          updatedAt: now,
        },
      ],
      squadRows: [
        {
          id: 'sq-1',
          eventId: 'evt-open-1',
          squadIndex: 1,
          name: 'Tổ Đội 1',
          laneRole: 'OFFENSE',
          maxSlots: 6,
        },
        {
          id: 'sq-2',
          eventId: 'evt-open-1',
          squadIndex: 2,
          name: 'Tổ Đội 2',
          laneRole: 'DEFENSE',
          maxSlots: 6,
        },
      ],
      assignmentRows: [
        {
          id: 'as-1',
          eventId: 'evt-open-1',
          squadId: 'sq-1',
          discordUserId: 'u1',
          slotIndex: 1,
          isLeader: true,
          assignedBy: 'off-1',
          assignedAt: now,
        },
        {
          id: 'as-2',
          eventId: 'evt-open-1',
          squadId: 'sq-1',
          discordUserId: 'u2',
          slotIndex: 2,
          isLeader: false,
          assignedBy: 'off-1',
          assignedAt: now,
        },
      ],
      ledgerRows: [
        {
          id: 'l1',
          guildId: 'g1',
          discordUserId: 'u1',
          eventId: 'evt-done-1',
          seasonKey: '2026-12',
          deltaPoints: 10,
          category: 'BANG_CHIEN',
          reason: 'BC 1',
          grantedBy: 'off-1',
          createdAt: now,
        },
        {
          id: 'l2',
          guildId: 'g1',
          discordUserId: 'u1',
          eventId: 'evt-done-2',
          seasonKey: '2026-12',
          deltaPoints: 10,
          category: 'BANG_CHIEN',
          reason: 'BC 2',
          grantedBy: 'off-1',
          createdAt: now,
        },
        {
          id: 'l3',
          guildId: 'g1',
          discordUserId: 'u1',
          eventId: 'evt-done-3',
          seasonKey: '2026-12',
          deltaPoints: 5,
          category: 'SCRIM',
          reason: 'Scrim',
          grantedBy: 'off-1',
          createdAt: now,
        },
        {
          id: 'l4',
          guildId: 'g1',
          discordUserId: 'u1',
          eventId: null,
          seasonKey: '2026-12',
          deltaPoints: -5,
          category: 'REDEEM',
          reason: 'Đổi quà',
          grantedBy: 'off-1',
          createdAt: now,
        },
        {
          id: 'l5',
          guildId: 'g1',
          discordUserId: 'u2',
          eventId: 'evt-done-1',
          seasonKey: '2026-12',
          deltaPoints: -5,
          category: 'NO_SHOW',
          reason: 'No-Show',
          grantedBy: 'off-1',
          createdAt: now,
        },
      ],
    });

    expect(registry.commands.has('stats')).toBe(true);
    expect(registry.commands.has('overview')).toBe(true);

    const makeSlash = (
      commandName: string,
      memberRoles: string[],
      userId: string,
      opts: Record<string, unknown> = {},
    ) => ({
      id: `int-${commandName}-${Math.random()}`,
      guildId: 'g1',
      guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
      user: { id: userId },
      commandName,
      member: makeMember(memberRoles),
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => opts.subcommand ?? null),
        getString: vi.fn((name: string) => (opts[name] as string | undefined) ?? null),
      },
    });

    // 1. /stats me (MEMBER allowed)
    const statsMe = makeSlash('stats', ['member-role'], 'u1', { subcommand: 'me' });
    await routeInteraction(statsMe as never, ctx);
    expect(statsMe.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const meEmbedJson = JSON.stringify(
      (statsMe.editReply.mock.calls[0]?.[0] as { embeds: Array<{ toJSON: () => unknown }> })
        .embeds[0]!.toJSON(),
    );
    expect(meEmbedJson).toContain('TiểuTố');
    expect(meEmbedJson).toContain('<:nth_to_van:100000000000000006>');
    expect(meEmbedJson).toContain('25'); // earnedPoints = 10 + 10 + 5
    expect(meEmbedJson).toContain('20'); // spendablePoints = 25 - 5
    expect(meEmbedJson).toContain('#1');

    // 2. /stats leader blocked for MEMBER, allowed for OFFICER
    const statsLeaderBlocked = makeSlash('stats', ['member-role'], 'u2', {
      subcommand: 'leader',
    });
    await routeInteraction(statsLeaderBlocked as never, ctx);
    expect(statsLeaderBlocked.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );
    expect(statsLeaderBlocked.deferReply).not.toHaveBeenCalled();

    const statsLeaderOk = makeSlash('stats', ['off-role'], 'off-1', {
      subcommand: 'leader',
      event_id: 'evt-open-1',
    });
    await routeInteraction(statsLeaderOk as never, ctx);
    expect(statsLeaderOk.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const leaderEmbedJson = JSON.stringify(
      (
        statsLeaderOk.editReply.mock.calls[0]?.[0] as {
          embeds: Array<{ toJSON: () => unknown }>;
        }
      ).embeds[0]!.toJSON(),
    );
    expect(leaderEmbedJson).toContain('2/60');
    expect(leaderEmbedJson).toContain('Tố Vấn');
    expect(leaderEmbedJson).toContain('Thiết Y');
    expect(leaderEmbedJson).toContain('202,500'); // avg CP of Squad 1: (195000 + 210000)/2
    expect(leaderEmbedJson).toContain('Chờ xác nhận vắng: 2');
    expect(leaderEmbedJson).toContain('Đã chốt: 0');
    expect(leaderEmbedJson).toContain('<@u1>');
    expect(leaderEmbedJson).toContain('<@u2>');
    expect(leaderEmbedJson).toContain('Hắc Long');

    // 3. /overview blocked for OFFICER, allowed for GUILD_MASTER
    const overviewBlocked = makeSlash('overview', ['off-role'], 'off-1');
    await routeInteraction(overviewBlocked as never, ctx);
    expect(overviewBlocked.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );
    expect(overviewBlocked.deferReply).not.toHaveBeenCalled();

    const overviewOk = makeSlash('overview', ['gm-role'], 'gm-1');
    await routeInteraction(overviewOk as never, ctx);
    expect(overviewOk.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const overviewJson = JSON.stringify(
      (overviewOk.editReply.mock.calls[0]?.[0] as { embeds: Array<{ toJSON: () => unknown }> })
        .embeds[0]!.toJSON(),
    );
    expect(overviewJson).toContain('66.7%');
    expect(overviewJson).toContain('33.3%');
    expect(overviewJson).toContain('Thắng · Thua · Hòa');
    expect(overviewJson).toContain('2 · 1 · 0');
    expect(overviewJson).toContain('Thần Tương');
    expect(overviewJson).toContain('<:nth_to_van:100000000000000006>');
    expect(overviewJson).toContain('█');
    expect(overviewJson).toContain('TiểuTố');
    expect(overviewJson).toContain('NgủĐông');
    expect(overviewJson).toContain('Thiếu **Thiết Y / Tank**');
    expect(overviewJson).toContain('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit');

    // 4. /stats autocomplete returns matching guild events
    const respond = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'stats-ac-1',
        guildId: 'g1',
        user: { id: 'off-1' },
        commandName: 'stats',
        isChatInputCommand: () => false,
        isAutocomplete: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        options: {
          getFocused: () => ({ name: 'event_id', value: 'cuối tuần' }),
        },
        respond,
      } as never,
      ctx,
    );
    expect(respond).toHaveBeenCalledWith([
      expect.objectContaining({ value: 'evt-open-1' }),
    ]);
  });

  it('renders /overview across multiple fields without dropping #10 leader or dormant overflow when 18-digit custom emojis exceed 950 chars', async () => {
    const now = new Date();
    const customEmoji = '<:nth_than_tuong:123456789012345678>';
    const customClasses = [
      {
        id: 'cls-tt-18',
        guildId: 'g1',
        code: 'than_tuong',
        nameVi: 'Thần Tương',
        roleGroup: 'RANGED_DPS',
        appEmojiId: '123456789012345678',
        emojiMarkup: customEmoji,
        logoUrl: 'https://cdn.discordapp.com/emojis/123456789012345678.png',
        colorHex: '#2563EB',
        sortOrder: 3,
        isActive: true,
      },
    ];

    const completedEvents = [1, 2, 3].map((idx) =>
      makeEventRow({
        id: `evt-hist-${idx}`,
        title: `Bang Chiến #${idx}`,
        matchResult: idx === 3 ? 'LOSS' : 'WIN',
        status: 'COMPLETED',
        startAt: new Date(now.getTime() - (4 - idx) * 7 * 24 * 60 * 60 * 1000),
      }),
    );

    const activeLeaders = Array.from({ length: 10 }, (_, idx) => ({
      discordUserId: `1000000000000000${String(idx + 1).padStart(2, '0')}`,
      ign: `TopLeaderDaiHiep_${String(idx + 1).padStart(2, '0')}`,
      combatPower: 220_000 - idx * 1000,
    }));

    const dormantMembers = Array.from({ length: 14 }, (_, idx) => ({
      discordUserId: `2000000000000000${String(idx + 1).padStart(2, '0')}`,
      ign: `NguDongDaiHiep_${String(idx + 1).padStart(2, '0')}`,
      combatPower: 150_000 - idx * 500,
    }));

    const profileRows = [...activeLeaders, ...dormantMembers].map((m, idx) => ({
      id: `prof-ov-${idx}`,
      guildId: 'g1',
      discordUserId: m.discordUserId,
      ign: m.ign,
      primaryClassId: 'cls-tt-18',
      secondaryClassId: null,
      combatPower: m.combatPower,
      updatedAt: now,
    }));

    const ledgerRows = activeLeaders.flatMap((leader, idx) =>
      completedEvents.map((evt, eIdx) => ({
        id: `led-ov-${idx}-${eIdx}`,
        guildId: 'g1',
        discordUserId: leader.discordUserId,
        eventId: evt.id,
        seasonKey: '2026-12',
        deltaPoints: 100 - idx * 5,
        category: 'BANG_CHIEN',
        reason: 'BC',
        grantedBy: 'gm-1',
        createdAt: now,
      })),
    );

    const { ctx } = makeTestContext({
      classRows: customClasses,
      profileRows,
      eventRows: completedEvents,
      ledgerRows,
    });

    const overviewInteraction = {
      id: 'ov-overflow-1',
      guildId: 'g1',
      guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
      user: { id: 'gm-1' },
      commandName: 'overview',
      member: makeMember(['gm-role']),
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => null),
        getString: vi.fn(() => null),
      },
    };

    await routeInteraction(overviewInteraction as never, ctx);
    expect(overviewInteraction.deferReply).toHaveBeenCalledWith({
      flags: MessageFlags.Ephemeral,
    });

    const replyPayload = overviewInteraction.editReply.mock.calls[0]?.[0] as {
      embeds: Array<{ toJSON: () => Record<string, unknown> }>;
    };
    expect(replyPayload.embeds.length).toBeGreaterThanOrEqual(1);

    const embedJsonList = replyPayload.embeds.map((e) => e.toJSON());
    for (const embedJson of embedJsonList) {
      const fields = (embedJson.fields as Array<{ name: string; value: string }>) ?? [];
      expect(fields.length).toBeLessThanOrEqual(25);
      for (const field of fields) {
        expect(field.name.length).toBeLessThanOrEqual(256);
        expect(field.value.length).toBeLessThanOrEqual(1024);
      }
      expect(JSON.stringify(embedJson).length).toBeLessThan(6000);
    }

    const combined = JSON.stringify(embedJsonList);
    expect(combined).toContain('#10');
    expect(combined).toContain('TopLeaderDaiHiep_10');
    expect(combined).toContain(customEmoji);
    expect(combined).toContain('2 thành viên khác');
  });

  it('batches /overview embeds across editReply and ephemeral followUp when combined embeds exceed 5850 chars so every message stays under 6000', async () => {
    const now = new Date();
    const sixteenClasses = Array.from({ length: 16 }, (_, idx) => {
      const idNum = String(idx + 1).padStart(2, '0');
      const emojiId = `1234567890123456${idNum}`;
      return {
        id: `cls-ov-${idNum}`,
        guildId: 'g1',
        code: `class_${idNum}`,
        nameVi: `Lưu Phái Tuyệt Đỉnh Hoàng Kim Giang Hồ Thứ ${idNum}`,
        roleGroup: idx === 0 ? 'HEALER' : idx === 1 ? 'TANK' : 'RANGED_DPS',
        appEmojiId: emojiId,
        emojiMarkup: `<:nth_class_long_${idNum}:${emojiId}>`,
        logoUrl: `https://cdn.discordapp.com/emojis/${emojiId}.png`,
        colorHex: '#EC4899',
        sortOrder: idx + 1,
        isActive: true,
      };
    });

    const completedEvents = Array.from({ length: 6 }, (_, i) => {
      const idx = i + 1;
      return makeEventRow({
        id: `evt-batch-${idx}`,
        title: `Đại Chiến Bang Hội Tuần Thứ ${idx}`,
        matchResult: idx % 2 === 0 ? 'LOSS' : 'WIN',
        status: 'COMPLETED',
        startAt: new Date(now.getTime() - (7 - idx) * 7 * 24 * 60 * 60 * 1000),
      });
    });

    const leaders = Array.from({ length: 10 }, (_, idx) => {
      const idNum = String(idx + 1).padStart(2, '0');
      return {
        discordUserId: `3000000000000000${idNum}`,
        ign: `DaiHiepTopBangHoi_${idNum}_SieuCapVoDichThienHaDeNhatCaoThuVoLam`,
        classId: `cls-ov-${idNum}`,
        combatPower: 250_000 - idx * 1000,
      };
    });

    const dormants = Array.from({ length: 16 }, (_, idx) => {
      const idNum = String(idx + 1).padStart(2, '0');
      return {
        discordUserId: `4000000000000000${idNum}`,
        ign: `NguDongLauNamTrongBang_${idNum}_CanNhacNhoThamGiaBangChienHangTuan`,
        classId: `cls-ov-${idNum}`,
        combatPower: 140_000 - idx * 500,
      };
    });

    const profileRows = [...leaders, ...dormants].map((m, idx) => ({
      id: `prof-batch-${idx}`,
      guildId: 'g1',
      discordUserId: m.discordUserId,
      ign: m.ign,
      primaryClassId: m.classId,
      secondaryClassId: null,
      combatPower: m.combatPower,
      updatedAt: now,
    }));

    const ledgerRows = leaders.flatMap((leader, idx) =>
      completedEvents.map((evt, eIdx) => ({
        id: `led-batch-${idx}-${eIdx}`,
        guildId: 'g1',
        discordUserId: leader.discordUserId,
        eventId: evt.id,
        seasonKey: '2026-12',
        deltaPoints: 120 - idx * 5,
        category: 'BANG_CHIEN',
        reason: 'BC',
        grantedBy: 'gm-1',
        createdAt: now,
      })),
    );

    const { ctx } = makeTestContext({
      guildRows: [
        {
          guildId: 'g1',
          name: 'Nghịch Thủy Hàn — Liên Minh Bang Hội Siêu Cấp Vô Địch Thiên Hạ Truyền Kỳ 2026',
          timezone: 'Asia/Ho_Chi_Minh',
          activeSeasonKey: '2026-12',
          guildMasterRoleId: 'gm-role',
          officerRoleId: 'off-role',
          memberRoleId: 'member-role',
          defaultEventChannelId: 'ch-event-1',
          welcomeChannelId: null,
          googleSheetId: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
          sheetSyncEnabled: true,
        },
      ],
      classRows: sixteenClasses,
      profileRows,
      eventRows: completedEvents,
      ledgerRows,
    });

    const overviewInteraction = {
      id: 'ov-batch-1',
      guildId: 'g1',
      guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
      user: { id: 'gm-1' },
      commandName: 'overview',
      member: makeMember(['gm-role']),
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => null),
        getString: vi.fn(() => null),
      },
    };

    await routeInteraction(overviewInteraction as never, ctx);

    expect(overviewInteraction.editReply).toHaveBeenCalledTimes(1);
    expect(overviewInteraction.followUp.mock.calls.length).toBeGreaterThanOrEqual(1);

    const firstPayload = overviewInteraction.editReply.mock.calls[0]?.[0] as {
      embeds: Array<{ toJSON: () => Record<string, unknown> }>;
    };
    const followUpPayloads = overviewInteraction.followUp.mock.calls.map((call) => {
      const payload = call[0] as {
        embeds: Array<{ toJSON: () => Record<string, unknown> }>;
        flags?: number;
      };
      expect(payload.flags).toBe(MessageFlags.Ephemeral);
      return payload;
    });

    const allPayloads = [firstPayload, ...followUpPayloads];
    let totalEmbedCount = 0;
    const allEmbedJsons: Array<Record<string, unknown>> = [];

    for (const payload of allPayloads) {
      expect(payload.embeds.length).toBeGreaterThanOrEqual(1);
      expect(payload.embeds.length).toBeLessThanOrEqual(10);
      const jsons = payload.embeds.map((e) => e.toJSON());
      totalEmbedCount += jsons.length;
      allEmbedJsons.push(...jsons);

      const combinedJsonChars = jsons.reduce((sum, item) => sum + JSON.stringify(item).length, 0);
      expect(combinedJsonChars).toBeLessThan(6000);
      expect(JSON.stringify(jsons).length).toBeLessThan(6000);
    }

    const totalCombinedJsonChars = allEmbedJsons.reduce(
      (sum, item) => sum + JSON.stringify(item).length,
      0,
    );
    expect(totalCombinedJsonChars).toBeGreaterThan(5850);
    expect(totalEmbedCount).toBeGreaterThan(1);
    const fullSerialized = JSON.stringify(allEmbedJsons);
    expect(fullSerialized).toContain('DaiHiepTopBangHoi_10_SieuCapVoDichThienHaDeNhatCaoThuVoLam');
    expect(fullSerialized).toContain('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
  });

  it('does not dispatch reminder if event status transitions to CANCELLED or LOCKED before atomic claim UPDATE', async () => {
    const now = new Date('2026-12-19T13:10:00.000Z');
    const cancelledRaceEvent = makeEventRow({
      id: 'evt-race-cancel',
      status: 'OPEN',
      startAt: new Date('2026-12-19T13:40:00.000Z'),
      remindBeforeMins: 60,
      reminderSent: false,
    });
    const lockedRaceEvent = makeEventRow({
      id: 'evt-race-lock',
      status: 'OPEN',
      startAt: new Date('2026-12-19T13:45:00.000Z'),
      remindBeforeMins: 60,
      reminderSent: false,
    });

    const { ctx, db, state } = makeTestContext({
      eventRows: [{ ...cancelledRaceEvent }, { ...lockedRaceEvent }],
    });

    const originalSelect = db.select;
    let firstEventSelect = true;
    db.select = vi.fn(() => {
      const fromFn = originalSelect().from;
      return {
        from: vi.fn((table: unknown) => {
          const tableQuery = fromFn(table);
          return {
            where: vi.fn(async (whereExpr?: unknown) => {
              const rows = await tableQuery.where(whereExpr);
              if (table === events && firstEventSelect) {
                firstEventSelect = false;
                // Snapshot copies as returned by initial SELECT, then simulate concurrent CANCEL/LOCK
                const snapshot = rows.map((r) => ({ ...r }));
                state.eventRows[0]!.status = 'CANCELLED';
                state.eventRows[1]!.status = 'LOCKED';
                return snapshot;
              }
              return rows;
            }),
          };
        }),
      };
    }) as never;

    const sendMock = vi.fn(async () => ({ id: 'msg-never', channelId: 'ch-event-1' }));
    const fakeClient = {
      channels: {
        fetch: vi.fn(async () => ({
          id: 'ch-event-1',
          send: sendMock,
        })),
      },
    };

    const tickResult = await runSchedulerTick(ctx, fakeClient as never, now);
    expect(tickResult.remindersSent).toBe(0);
    expect(sendMock).not.toHaveBeenCalled();
    expect(state.eventRows[0]?.reminderSent).toBe(false);
    expect(state.eventRows[1]?.reminderSent).toBe(false);
  });

  it('rolls back recurrenceCron claim atomically inside db.transaction when recurring event insert fails', async () => {
    const now = new Date('2026-12-19T13:10:00.000Z');
    const pastRecurringEvent = makeEventRow({
      id: 'evt-rec-fail',
      title: 'Bang Chiến Rollback Test',
      startAt: new Date('2026-12-19T13:00:00.000Z'),
      remindBeforeMins: 60,
      reminderSent: true,
      recurrenceCron: '0 20 * * 6',
      channelId: 'ch-event-1',
    });

    const { ctx, db, state, sheetsSync } = makeTestContext({
      eventRows: [{ ...pastRecurringEvent }],
    });

    db.insert = vi.fn(() => ({
      values: vi.fn(() => {
        const errPromise = Promise.reject(new Error('transient DB insert error')) as Promise<
          never
        > & {
          returning: () => Promise<never>;
        };
        errPromise.returning = vi.fn(async () => {
          throw new Error('transient DB insert error');
        });
        return errPromise;
      }),
    })) as never;

    const sendMock = vi.fn(async () => ({ id: 'msg-never', channelId: 'ch-event-1' }));
    const fakeClient = {
      channels: {
        fetch: vi.fn(async () => ({
          id: 'ch-event-1',
          send: sendMock,
        })),
      },
    };

    const tickResult = await runSchedulerTick(ctx, fakeClient as never, now);
    expect(tickResult.recurringSpawned).toBe(0);
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(state.eventRows).toHaveLength(1);
    expect(state.eventRows[0]?.recurrenceCron).toBe('0 20 * * 6');
    expect(sendMock).not.toHaveBeenCalled();
    expect(sheetsSync.schedule).not.toHaveBeenCalled();
  });
});
