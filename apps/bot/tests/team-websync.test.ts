import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import sharp from 'sharp';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import {
  events,
  eventSignups,
  eventSquads,
  gameClasses,
  guilds,
  memberProfiles,
  squadAssignments,
  webSyncJobs,
  type EventRow,
  type GameClassRow,
} from '@nth/db';
import { createLogger, loadEnv, type AppEnv } from '@nth/shared';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';
import { routeInteraction } from '../src/events/interactionCreate.js';
import { createCommandRegistry } from '../src/commands/index.js';
import {
  DEFAULT_LANE_ROLES,
  autoBalanceAndSaveSquads,
  findLowestOpenSlotIndex,
  initEventSquads,
  moveMemberToSquad,
  renderTeamRosterEmbeds,
  type MemberView,
  type SquadView,
} from '../src/services/team.service.js';
import {
  processPendingWebSyncJobs,
  startWebSyncPoller,
} from '../src/services/web-sync.service.js';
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

function makeClasses(guildId = 'g1'): GameClassRow[] {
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
      id: 'cls-huyet-ha',
      guildId,
      code: 'huyet_ha',
      nameVi: 'Huyết Hà',
      roleGroup: 'MELEE_DPS',
      appEmojiId: '100000000000000002',
      emojiMarkup: '<:nth_huyet_ha:100000000000000002>',
      logoUrl: 'https://cdn.discordapp.com/emojis/100000000000000002.png',
      colorHex: '#B91C1C',
      sortOrder: 2,
      isActive: true,
    },
  ];
}

function makeEventRow(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: 'evt-team-1',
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

interface MockTeamDbState {
  guildRows: Array<Record<string, unknown>>;
  classRows: Array<Record<string, unknown>>;
  profileRows: Array<Record<string, unknown>>;
  eventRows: Array<Record<string, unknown>>;
  signupRows: Array<Record<string, unknown>>;
  squadRows: Array<Record<string, unknown>>;
  assignmentRows: Array<Record<string, unknown>>;
  webSyncJobRows: Array<Record<string, unknown>>;
}

function makeMockTeamDb(initial: Partial<MockTeamDbState> = {}) {
  let seq = 1;
  const state: MockTeamDbState = {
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
    classRows: initial.classRows ?? makeClasses('g1').map((c) => ({ ...c })),
    profileRows: initial.profileRows ?? [],
    eventRows: initial.eventRows ?? [],
    signupRows: initial.signupRows ?? [],
    squadRows: initial.squadRows ?? [],
    assignmentRows: initial.assignmentRows ?? [],
    webSyncJobRows: initial.webSyncJobRows ?? [],
  };

  function getRowsForTable(table: unknown): Array<Record<string, unknown>> {
    if (table === guilds) return state.guildRows;
    if (table === gameClasses) return state.classRows;
    if (table === memberProfiles) return state.profileRows;
    if (table === events) return state.eventRows;
    if (table === eventSignups) return state.signupRows;
    if (table === eventSquads) return state.squadRows;
    if (table === squadAssignments) return state.assignmentRows;
    if (table === webSyncJobs) return state.webSyncJobRows;
    return [];
  }

  function setRowsForTable(table: unknown, rows: Array<Record<string, unknown>>): void {
    if (table === guilds) state.guildRows = rows;
    else if (table === gameClasses) state.classRows = rows;
    else if (table === memberProfiles) state.profileRows = rows;
    else if (table === events) state.eventRows = rows;
    else if (table === eventSignups) state.signupRows = rows;
    else if (table === eventSquads) state.squadRows = rows;
    else if (table === squadAssignments) state.assignmentRows = rows;
    else if (table === webSyncJobs) state.webSyncJobRows = rows;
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

    if (isComparison(' = ') || isComparison(' > ')) {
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
      if (isComparison(' > ')) {
        return Number(row[propKey]) > Number(paramChunk.value);
      }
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

  function snapshotState(): MockTeamDbState {
    return {
      guildRows: state.guildRows.map((r) => ({ ...r })),
      classRows: state.classRows.map((r) => ({ ...r })),
      profileRows: state.profileRows.map((r) => ({ ...r })),
      eventRows: state.eventRows.map((r) => ({ ...r })),
      signupRows: state.signupRows.map((r) => ({ ...r })),
      squadRows: state.squadRows.map((r) => ({ ...r })),
      assignmentRows: state.assignmentRows.map((r) => ({ ...r })),
      webSyncJobRows: state.webSyncJobRows.map((r) => ({ ...r })),
    };
  }

  const db = {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => {
        const colMap = buildColumnMap(table);
        const sortRows = (list: Array<Record<string, unknown>>) => {
          const copy = [...list];
          if (table === eventSquads) {
            copy.sort((a, b) => Number(a.squadIndex) - Number(b.squadIndex));
          } else if (table === squadAssignments) {
            copy.sort((a, b) => Number(a.slotIndex) - Number(b.slotIndex));
          } else if (table === eventSignups) {
            copy.sort(
              (a, b) =>
                new Date(a.signedAt as Date | string).getTime() -
                new Date(b.signedAt as Date | string).getTime(),
            );
          } else if (table === webSyncJobs) {
            copy.sort(
              (a, b) =>
                new Date(a.createdAt as Date | string).getTime() -
                new Date(b.createdAt as Date | string).getTime(),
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
            makeResult(
              getRowsForTable(table).filter((row) => matchesWhereExpr(colMap, row, whereExpr)),
            ),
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

          if (table === eventSquads) {
            for (const item of items) {
              const idx = state.squadRows.findIndex(
                (r) => r.eventId === item.eventId && r.squadIndex === item.squadIndex,
              );
              if (idx >= 0) {
                state.squadRows[idx] = {
                  ...state.squadRows[idx],
                  ...(conflictPatch ?? item),
                };
                out.push(state.squadRows[idx]!);
              } else {
                const row: Record<string, unknown> = {
                  id: item.id ?? `sq-uuid-${seq++}`,
                  laneRole: null,
                  maxSlots: 6,
                  ...item,
                };
                state.squadRows.push(row);
                out.push(row);
              }
            }
          } else if (table === squadAssignments) {
            for (const item of items) {
              const dupUser = state.assignmentRows.some(
                (r) => r.eventId === item.eventId && r.discordUserId === item.discordUserId,
              );
              const dupSlot = state.assignmentRows.some(
                (r) => r.squadId === item.squadId && r.slotIndex === item.slotIndex,
              );
              if (dupUser) {
                throw new Error(
                  `duplicate key violates unique constraint squad_assignments_event_user_unique`,
                );
              }
              if (dupSlot) {
                throw new Error(
                  `duplicate key violates unique constraint squad_assignments_squad_slot_unique`,
                );
              }
              const row: Record<string, unknown> = {
                id: item.id ?? `assign-uuid-${seq++}`,
                isLeader: false,
                assignedAt: new Date(),
                ...item,
              };
              state.assignmentRows.push(row);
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
          const p = Promise.resolve().then(() => applyInsert(opts?.set)) as Promise<
            Array<Record<string, unknown>>
          > & {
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
    delete: vi.fn((table: unknown) => ({
      where: vi.fn((whereExpr?: unknown) => {
        const rows = getRowsForTable(table);
        const colMap = buildColumnMap(table);
        const remaining: Array<Record<string, unknown>> = [];
        const deleted: Array<Record<string, unknown>> = [];
        for (const row of rows) {
          if (matchesWhereExpr(colMap, row, whereExpr)) {
            deleted.push(row);
          } else {
            remaining.push(row);
          }
        }
        setRowsForTable(table, remaining);
        if (table === eventSquads && deleted.length > 0) {
          const deletedSquadIds = new Set(deleted.map((s) => s.id));
          state.assignmentRows = state.assignmentRows.filter(
            (a) => !deletedSquadIds.has(a.squadId),
          );
        }
        const promise = Promise.resolve(deleted) as Promise<typeof deleted> & {
          returning: () => Promise<typeof deleted>;
        };
        promise.returning = vi.fn(async () => deleted);
        return promise;
      }),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const backup = snapshotState();
      try {
        return await fn(db);
      } catch (err) {
        state.guildRows = backup.guildRows;
        state.classRows = backup.classRows;
        state.profileRows = backup.profileRows;
        state.eventRows = backup.eventRows;
        state.signupRows = backup.signupRows;
        state.squadRows = backup.squadRows;
        state.assignmentRows = backup.assignmentRows;
        state.webSyncJobRows = backup.webSyncJobRows;
        throw err;
      }
    }),
  };

  return { db, state };
}

function makeMember(roleIds: string[] = ['off-role']) {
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

function makeBotContext(initial: Partial<MockTeamDbState> = {}) {
  const { db, state } = makeMockTeamDb(initial);
  const registry = createCommandRegistry();
  const sheetsSync = {
    schedule: vi.fn(),
    flushNow: vi.fn(async () => undefined),
  };

  const ctx: BotContext = {
    env: makeTestEnv(),
    db: db as never,
    dbPing: async () => 3,
    logger: createLogger('team-websync-test', { writeToFile: false, level: 'debug' }),
    diagnostics: new RuntimeDiagnostics(),
    commands: registry.commands,
    buttonHandlers: registry.buttonHandlers,
    selectHandlers: registry.selectHandlers,
    modalHandlers: registry.modalHandlers,
    sheetsSync,
  };

  return { ctx, db, state, sheetsSync };
}

describe('Squad Management & Web Sync Jobs', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('findLowestOpenSlotIndex finds lowest gap and returns null when squad is full', () => {
    expect(findLowestOpenSlotIndex([1, 3, 4], 6)).toBe(2);
    expect(findLowestOpenSlotIndex([1, 2, 3, 4, 5, 6], 6)).toBeNull();
    expect(findLowestOpenSlotIndex([], 6)).toBe(1);
    expect(findLowestOpenSlotIndex([2, 3], 6)).toBe(1);
  });

  it('renderTeamRosterEmbeds formats 10 squads × 6 players with class emojis, leader icons, and lane badges under Discord 6000-char embed limit', () => {
    const classes = makeClasses('g1');
    const squads: SquadView[] = Array.from({ length: 10 }, (_, sqIdx) => {
      const members: MemberView[] = Array.from({ length: 6 }, (__, slotIdx) => {
        const cls = classes[(sqIdx + slotIdx) % classes.length]!;
        return {
          discordUserId: `u-${sqIdx + 1}-${slotIdx + 1}`,
          ign: `TuyenThu_${String(sqIdx + 1).padStart(2, '0')}_${slotIdx + 1}`,
          classEmoji: cls.emojiMarkup,
          classCode: cls.code,
          classNameVi: cls.nameVi,
          roleGroup: cls.roleGroup,
          combatPower: 195_000 - sqIdx * 1000 - slotIdx * 500,
          slotIndex: slotIdx + 1,
          isLeader: slotIdx === 0,
        };
      });
      return {
        squadIndex: sqIdx + 1,
        name: `Tổ Đội ${sqIdx + 1}`,
        laneRole: DEFAULT_LANE_ROLES[sqIdx % DEFAULT_LANE_ROLES.length]!,
        maxSlots: 6,
        members,
      };
    });

    const reserves: MemberView[] = Array.from({ length: 5 }, (_, idx) => ({
      discordUserId: `res-${idx + 1}`,
      ign: `DuBi_${idx + 1}`,
      classEmoji: '<:nth_than_tuong:100000000000000003>',
      combatPower: 140_000 - idx * 500,
    }));

    const embeds = renderTeamRosterEmbeds('Bang Chiến Thứ 7 vs Thiên Long', squads, reserves);
    expect(embeds.length).toBeGreaterThanOrEqual(1);

    const combinedJson = JSON.stringify(embeds.map((e) => e.toJSON()));
    for (const embed of embeds) {
      const json = embed.toJSON();
      expect(JSON.stringify(json).length).toBeLessThan(6000);
      expect((json.fields ?? []).length).toBeLessThanOrEqual(25);
      for (const field of json.fields ?? []) {
        expect(field.name.length).toBeLessThanOrEqual(256);
        expect(field.value.length).toBeLessThanOrEqual(1024);
      }
    }

    expect(combinedJson).toContain('👑');
    expect(combinedJson).toContain('<:nth_thiet_y:100000000000000001>');
    expect(combinedJson).toContain('<:nth_to_van:100000000000000006>');
    expect(combinedJson).toContain('⚔️ Tấn công');
    expect(combinedJson).toContain('🛡️ Phòng thủ');
    expect(combinedJson).toContain('🗡️ Đánh sườn');
    expect(combinedJson).toContain('🗼 Trụ');
    expect(combinedJson).toContain('TuyenThu_01_1');
    expect(combinedJson).toContain('TuyenThu_10_6');
    expect(combinedJson).toContain('DuBi_1');
  });

  it('processPendingWebSyncJobs executes multiple jobs, marks successful DONE, and marks failing FAILED without aborting batch', async () => {
    const { db, state } = makeMockTeamDb({
      webSyncJobRows: [
        {
          id: 'job-1',
          guildId: 'g1',
          eventId: 'evt-1',
          action: 'REFRESH_EVENT_EMBED',
          status: 'PENDING',
          payload: {},
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:01.000Z'),
          processedAt: null,
        },
        {
          id: 'job-2',
          guildId: 'g1',
          eventId: 'evt-broken',
          action: 'REFRESH_EVENT_EMBED',
          status: 'PENDING',
          payload: {},
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:02.000Z'),
          processedAt: null,
        },
        {
          id: 'job-3',
          guildId: 'g1',
          eventId: 'evt-3',
          action: 'SYNC_GOOGLE_SHEET',
          status: 'PENDING',
          payload: {},
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:03.000Z'),
          processedAt: null,
        },
        {
          id: 'job-4',
          guildId: 'g1',
          eventId: null,
          action: 'SYNC_CLASS_EMOJI',
          status: 'PENDING',
          payload: {},
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:04.000Z'),
          processedAt: null,
        },
        {
          id: 'job-already-done',
          guildId: 'g1',
          eventId: 'evt-old',
          action: 'SYNC_GOOGLE_SHEET',
          status: 'DONE',
          payload: {},
          errorMessage: null,
          createdAt: new Date('2026-12-12T08:59:00.000Z'),
          processedAt: new Date('2026-12-12T08:59:05.000Z'),
        },
      ],
    });

    const refreshMock = vi.fn(async (_client: unknown, _db: unknown, eventId: string) => {
      if (eventId === 'evt-broken') {
        throw new Error('Discord Unknown Message 10008');
      }
    });
    const sheetsScheduleMock = vi.fn();
    const emojiSyncMock = vi.fn(async () => ({ created: 1, reused: 9, skipped: 0 }));

    const result = await processPendingWebSyncJobs({
      db: db as never,
      client: { channels: {} as never, application: null },
      logger: createLogger('websync-test', { writeToFile: false }),
      sheetsSync: { schedule: sheetsScheduleMock, flushNow: vi.fn(async () => undefined) },
      refreshEventMessage: refreshMock,
      syncClassEmojis: emojiSyncMock,
    });

    expect(result).toEqual({ processed: 3, failed: 1 });
    expect(refreshMock).toHaveBeenCalledTimes(2);
    expect(sheetsScheduleMock).toHaveBeenCalledWith('g1', 'evt-1');
    expect(sheetsScheduleMock).toHaveBeenCalledWith('g1', 'evt-3');
    expect(sheetsScheduleMock).not.toHaveBeenCalledWith('g1', 'evt-broken');
    expect(emojiSyncMock).toHaveBeenCalledTimes(1);

    const job1 = state.webSyncJobRows.find((j) => j.id === 'job-1')!;
    const job2 = state.webSyncJobRows.find((j) => j.id === 'job-2')!;
    const job3 = state.webSyncJobRows.find((j) => j.id === 'job-3')!;
    const job4 = state.webSyncJobRows.find((j) => j.id === 'job-4')!;

    expect(job1.status).toBe('DONE');
    expect(job1.errorMessage).toBeNull();
    expect(job1.processedAt).toBeInstanceOf(Date);

    expect(job2.status).toBe('FAILED');
    expect(job2.errorMessage).toContain('Discord Unknown Message 10008');
    expect(job2.processedAt).toBeInstanceOf(Date);

    expect(job3.status).toBe('DONE');
    expect(job4.status).toBe('DONE');
  });

  it('startWebSyncPoller enforces concurrency mutex and stops cleanly when stop() is called', async () => {
    vi.useFakeTimers();
    let resolveSlowQuery!: (rows: Array<Record<string, unknown>>) => void;
    let queryCalls = 0;

    const slowDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: vi.fn(
                () =>
                  new Promise<Array<Record<string, unknown>>>((resolve) => {
                    queryCalls += 1;
                    resolveSlowQuery = resolve;
                  }),
              ),
            })),
          })),
        })),
      })),
    };

    const { ctx } = makeBotContext();
    ctx.db = slowDb as never;

    const poller = startWebSyncPoller(ctx, { channels: {} } as never, 5000);

    // Trigger 3 intervals while the first poll is still blocked -> mutex prevents overlap
    await vi.advanceTimersByTimeAsync(15_000);
    expect(queryCalls).toBe(1);

    resolveSlowQuery([]);
    await Promise.resolve();
    await Promise.resolve();

    // Next 5s tick executes normally now that mutex released
    await vi.advanceTimersByTimeAsync(5_000);
    expect(queryCalls).toBe(2);

    resolveSlowQuery([]);
    await Promise.resolve();

    poller.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(queryCalls).toBe(2);
  });

  it('autoBalanceAndSaveSquads and moveMemberToSquad persist atomically in db.transaction and move claims lowest open slot', async () => {
    const eventRow = makeEventRow({ maxPlayers: 12, partySize: 6 });
    const classes = makeClasses('g1');
    const signupRows = Array.from({ length: 13 }, (_, idx) => {
      const cls = classes[idx % classes.length]!;
      return {
        id: `sig-${idx + 1}`,
        eventId: eventRow.id,
        discordUserId: `u-${idx + 1}`,
        classId: cls.id,
        status: 'CONFIRMED',
        attendanceStatus: 'PENDING',
        note: null,
        combatPowerSnapshot: 180_000 - idx * 1000,
        signedAt: new Date(1_700_000_000_000 + idx * 1000),
        updatedAt: new Date(),
      };
    });
    const profileRows = signupRows.map((s, idx) => ({
      id: `prof-${idx + 1}`,
      guildId: 'g1',
      discordUserId: s.discordUserId,
      ign: `NhanVat_${idx + 1}`,
      primaryClassId: s.classId,
      secondaryClassId: null,
      combatPower: s.combatPowerSnapshot,
      updatedAt: new Date(),
    }));

    const { db, state } = makeMockTeamDb({
      eventRows: [{ ...eventRow }],
      signupRows,
      profileRows,
    });

    const squads = await initEventSquads(db as never, eventRow.id);
    expect(squads).toHaveLength(2);
    expect(squads.map((s) => s.laneRole)).toEqual(['OFFENSE', 'OFFENSE']);

    const balanced = await autoBalanceAndSaveSquads(db as never, eventRow.id, 'officer-1');
    expect(balanced.squads).toHaveLength(2);
    expect(balanced.reserves).toHaveLength(1);
    expect(state.assignmentRows).toHaveLength(12);
    expect(db.transaction).toHaveBeenCalled();

    // Remove slot 2 from squad 1 manually in mock to create a gap [1, 3, 4, 5, 6]
    const squad1 = state.squadRows.find((s) => s.squadIndex === 1)!;
    const removed = state.assignmentRows.find(
      (a) => a.squadId === squad1.id && a.slotIndex === 2,
    )!;
    state.assignmentRows = state.assignmentRows.filter((a) => a.id !== removed.id);

    // Move reserve user into squad 1 -> must claim slot 2 (lowest open slot)
    const movedReserve = await moveMemberToSquad(db as never, {
      eventId: eventRow.id,
      userId: balanced.reserves[0]!.userId,
      targetSquadIndex: 1,
      isLeader: true,
      officerId: 'officer-1',
    });
    expect(movedReserve).toEqual({ squadIndex: 1, slotIndex: 2 });

    const newLeaderRows = state.assignmentRows.filter(
      (a) => a.squadId === squad1.id && a.isLeader === true,
    );
    expect(newLeaderRows).toHaveLength(1);
    expect(newLeaderRows[0]!.discordUserId).toBe(balanced.reserves[0]!.userId);

    // Now squad 1 is full [1..6]; moving a squad 2 member into squad 1 must fail and roll back cleanly
    const squad2Member = state.assignmentRows.find((a) => a.squadId !== squad1.id)!;
    await expect(
      moveMemberToSquad(db as never, {
        eventId: eventRow.id,
        userId: String(squad2Member.discordUserId),
        targetSquadIndex: 1,
        officerId: 'officer-1',
      }),
    ).rejects.toThrow();
    expect(
      state.assignmentRows.some((a) => a.discordUserId === squad2Member.discordUserId),
    ).toBe(true);
  });

  it('registers /team command (minTier OFFICER) and executes init, auto-balance, move, publish with MessageFlags.Ephemeral', async () => {
    const eventRow = makeEventRow({ maxPlayers: 12, partySize: 6 });
    const classes = makeClasses('g1');
    const signupRows = Array.from({ length: 8 }, (_, idx) => {
      const cls = classes[idx % classes.length]!;
      return {
        id: `sig-${idx + 1}`,
        eventId: eventRow.id,
        discordUserId: `u-${idx + 1}`,
        classId: cls.id,
        status: 'CONFIRMED',
        attendanceStatus: 'PENDING',
        note: null,
        combatPowerSnapshot: 170_000 - idx * 500,
        signedAt: new Date(1_700_000_000_000 + idx * 1000),
        updatedAt: new Date(),
      };
    });

    const { ctx, state, sheetsSync } = makeBotContext({
      eventRows: [{ ...eventRow }],
      signupRows,
    });

    const teamCmd = ctx.commands.get('team');
    expect(teamCmd).toBeDefined();
    expect(teamCmd?.minTier).toBe('OFFICER');

    // Member blocked via RBAC
    const memberReply = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'team-deny-1',
        guildId: 'g1',
        user: { id: 'u-member' },
        commandName: 'team',
        member: makeMember(['member-role']),
        replied: false,
        deferred: false,
        isChatInputCommand: () => true,
        isAutocomplete: () => false,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        reply: memberReply,
      } as never,
      ctx,
    );
    expect(memberReply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const officerMember = makeMember(['off-role']);

    // 1. /team init
    const initInteraction = {
      id: 'team-init-1',
      guildId: 'g1',
      user: { id: 'off-1' },
      commandName: 'team',
      member: officerMember,
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'init'),
        getString: vi.fn((name: string) => (name === 'event_id' ? eventRow.id : null)),
        getInteger: vi.fn((name: string) => {
          if (name === 'squad_count') return 2;
          if (name === 'party_size') return 6;
          return null;
        }),
      },
    };
    await routeInteraction(initInteraction as never, ctx);
    expect(initInteraction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(state.squadRows).toHaveLength(2);
    expect(initInteraction.editReply).toHaveBeenCalledTimes(1);

    // 2. /team auto-balance
    const balInteraction = {
      ...initInteraction,
      id: 'team-bal-1',
      deferred: false,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'auto-balance'),
        getString: vi.fn((name: string) => (name === 'event_id' ? eventRow.id : null)),
      },
    };
    await routeInteraction(balInteraction as never, ctx);
    expect(state.assignmentRows).toHaveLength(8);
    expect(sheetsSync.schedule).toHaveBeenCalledWith('g1', eventRow.id);
    expect(balInteraction.editReply).toHaveBeenCalledTimes(1);

    // 3. /team move
    const moveInteraction = {
      ...initInteraction,
      id: 'team-move-1',
      deferred: false,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'move'),
        getString: vi.fn((name: string) => (name === 'event_id' ? eventRow.id : null)),
        getUser: vi.fn(() => ({ id: 'u-1' })),
        getInteger: vi.fn(() => 2),
        getBoolean: vi.fn(() => true),
      },
    };
    await routeInteraction(moveInteraction as never, ctx);
    const u1Assignment = state.assignmentRows.find((a) => a.discordUserId === 'u-1')!;
    const sq2 = state.squadRows.find((s) => s.squadIndex === 2)!;
    expect(u1Assignment.squadId).toBe(sq2.id);
    expect(u1Assignment.isLeader).toBe(true);

    // 4. /team publish
    const channelSend = vi.fn(async () => ({ id: 'pub-msg-1', channelId: 'ch-pub-1' }));
    const publishInteraction = {
      ...initInteraction,
      id: 'team-pub-1',
      deferred: false,
      channel: { id: 'ch-pub-1', send: channelSend },
      guild: {
        channels: {
          fetch: vi.fn(async () => ({ id: 'ch-pub-1', send: channelSend })),
        },
      },
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'publish'),
        getString: vi.fn((name: string) => (name === 'event_id' ? eventRow.id : null)),
        getChannel: vi.fn(() => ({ id: 'ch-pub-1', send: channelSend })),
      },
    };
    await routeInteraction(publishInteraction as never, ctx);
    expect(channelSend).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );
    expect(publishInteraction.editReply).toHaveBeenCalledTimes(1);

    // 5. /team autocomplete filters cancelled events
    state.eventRows.push(
      makeEventRow({ id: 'evt-cancelled', title: 'Cancelled Scrim', status: 'CANCELLED' }),
    );
    const respondMock = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'team-ac-1',
        guildId: 'g1',
        user: { id: 'off-1' },
        commandName: 'team',
        isChatInputCommand: () => false,
        isAutocomplete: () => true,
        options: {
          getFocused: () => ({ name: 'event_id', value: '' }),
        },
        respond: respondMock,
      } as never,
      ctx,
    );
    expect(respondMock).toHaveBeenCalledWith([
      {
        name: `[OPEN] ${eventRow.title} (${eventRow.id.slice(0, 8)})`,
        value: eventRow.id,
      },
    ]);
  });

  it('paginates oversized 18-squad rosters across multiple Embeds strictly under 6000 JSON chars each', () => {
    const classes = makeClasses('g1');
    const squads: SquadView[] = Array.from({ length: 18 }, (_, sqIdx) => ({
      squadIndex: sqIdx + 1,
      name: `Tổ Đội ${sqIdx + 1}`,
      laneRole: DEFAULT_LANE_ROLES[sqIdx % DEFAULT_LANE_ROLES.length]!,
      maxSlots: 6,
      members: Array.from({ length: 6 }, (__, slotIdx) => {
        const cls = classes[(sqIdx + slotIdx) % classes.length]!;
        return {
          discordUserId: `heavy-${sqIdx}-${slotIdx}`,
          ign: `DaiHiepTruongTen_${String(sqIdx + 1).padStart(2, '0')}_${slotIdx + 1}`,
          classEmoji: cls.emojiMarkup,
          combatPower: 200_000 - sqIdx * 1000,
          slotIndex: slotIdx + 1,
          isLeader: slotIdx === 0,
        };
      }),
    }));

    const embeds = renderTeamRosterEmbeds('Bang Chiến Siêu Cấp 100+', squads, []);
    expect(embeds.length).toBeGreaterThanOrEqual(2);
    for (const embed of embeds) {
      const json = embed.toJSON();
      expect(JSON.stringify(json).length).toBeLessThan(6000);
      expect((json.fields ?? []).length).toBeLessThanOrEqual(25);
      for (const field of json.fields ?? []) {
        expect(field.name.length).toBeLessThanOrEqual(256);
        expect(field.value.length).toBeLessThanOrEqual(1024);
      }
    }
  });

  it('handles unknown web_sync_jobs actions and missing eventId as FAILED without blocking remaining batch', async () => {
    const { db, state } = makeMockTeamDb({
      webSyncJobRows: [
        {
          id: 'job-missing-evt',
          guildId: 'g1',
          eventId: null,
          action: 'REFRESH_EVENT_EMBED',
          status: 'PENDING',
          payload: {},
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:01.000Z'),
          processedAt: null,
        },
        {
          id: 'job-unknown',
          guildId: 'g1',
          eventId: null,
          action: 'DO_SOMETHING_UNKNOWN',
          status: 'PENDING',
          payload: {},
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:02.000Z'),
          processedAt: null,
        },
        {
          id: 'job-ok',
          guildId: 'g1',
          eventId: 'evt-9',
          action: 'SYNC_GOOGLE_SHEET',
          status: 'PENDING',
          payload: {},
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:03.000Z'),
          processedAt: null,
        },
      ],
    });

    const result = await processPendingWebSyncJobs({
      db: db as never,
      client: { channels: {} as never, application: null },
      logger: createLogger('websync-edge-test', { writeToFile: false }),
      sheetsSync: { schedule: vi.fn(), flushNow: vi.fn(async () => undefined) },
    });

    expect(result).toEqual({ processed: 1, failed: 2 });
    expect(state.webSyncJobRows.find((j) => j.id === 'job-missing-evt')?.status).toBe('FAILED');
    expect(state.webSyncJobRows.find((j) => j.id === 'job-unknown')?.status).toBe('FAILED');
    expect(state.webSyncJobRows.find((j) => j.id === 'job-ok')?.status).toBe('DONE');
  });

  it('passes AbortSignal timeout to remote logo fetch and rejects oversized Content-Length before reading arrayBuffer', async () => {
    const validPng = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 4,
        background: { r: 236, g: 72, b: 153, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const oversizedArrayBuffer = vi.fn(async () => new ArrayBuffer(8));
    const oversizedCancel = vi.fn(async () => undefined);
    const validArrayBuffer = vi.fn(async () =>
      validPng.buffer.slice(validPng.byteOffset, validPng.byteOffset + validPng.byteLength),
    );

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('oversized.png')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(5 * 1024 * 1024) }),
          body: { cancel: oversizedCancel },
          arrayBuffer: oversizedArrayBuffer,
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(validPng.byteLength) }),
        arrayBuffer: validArrayBuffer,
      } as unknown as Response;
    });

    const { db, state } = makeMockTeamDb({
      webSyncJobRows: [
        {
          id: 'job-logo-too-big',
          guildId: 'g1',
          eventId: null,
          action: 'SYNC_CLASS_EMOJI',
          status: 'PENDING',
          payload: {
            classCode: 'to_van',
            imageUrl: 'https://cdn.example.com/oversized.png',
          },
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:01.000Z'),
          processedAt: null,
        },
        {
          id: 'job-logo-ok',
          guildId: 'g1',
          eventId: null,
          action: 'SYNC_CLASS_EMOJI',
          status: 'PENDING',
          payload: {
            classCode: 'to_van',
            imageUrl: 'https://cdn.example.com/valid.png',
          },
          errorMessage: null,
          createdAt: new Date('2026-12-12T09:00:02.000Z'),
          processedAt: null,
        },
      ],
    });

    const emojiCreate = vi.fn(async ({ name }: { name: string }) => ({
      id: '999000111222',
      name,
      imageURL: () => 'https://cdn.discordapp.com/emojis/999000111222.png',
    }));
    const fakeClient = {
      channels: {} as never,
      application: {
        emojis: {
          fetch: vi.fn(async () => new Map()),
          create: emojiCreate,
          delete: vi.fn(async () => undefined),
        },
      },
    };

    const result = await processPendingWebSyncJobs({
      db: db as never,
      client: fakeClient as never,
      logger: createLogger('websync-fetch-test', { writeToFile: false }),
    });

    expect(result).toEqual({ processed: 1, failed: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const call of fetchSpy.mock.calls) {
      expect(call[1]?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(oversizedArrayBuffer).not.toHaveBeenCalled();
    expect(oversizedCancel).toHaveBeenCalledTimes(1);
    expect(validArrayBuffer).toHaveBeenCalledTimes(1);
    expect(emojiCreate).toHaveBeenCalledTimes(1);

    const failedJob = state.webSyncJobRows.find((j) => j.id === 'job-logo-too-big')!;
    const okJob = state.webSyncJobRows.find((j) => j.id === 'job-logo-ok')!;
    expect(failedJob.status).toBe('FAILED');
    expect(failedJob.errorMessage).toMatch(/4 MB|Content-Length/i);
    expect(okJob.status).toBe('DONE');
  });

  it('/team publish does NOT silently fall back when explicit channel option cannot be resolved as a sendable text channel', async () => {
    const eventRow = makeEventRow({ channelId: 'ch-default-event' });
    const { ctx, state } = makeBotContext({
      eventRows: [{ ...eventRow }],
    });
    await initEventSquads(ctx.db, eventRow.id, { squadCount: 2, partySize: 6 });
    expect(state.squadRows).toHaveLength(2);

    const fallbackCurrentSend = vi.fn(async () => ({ id: 'should-not-send' }));
    const fallbackDefaultSend = vi.fn(async () => ({ id: 'should-not-send-default' }));
    const editReply = vi.fn(async () => undefined);

    const interaction = {
      id: 'team-pub-explicit-fail',
      guildId: 'g1',
      user: { id: 'off-1' },
      commandName: 'team',
      member: makeMember(['off-role']),
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      channel: { id: 'ch-current-1', send: fallbackCurrentSend },
      guild: {
        channels: {
          fetch: vi.fn(async (id: string) => {
            if (id === 'ch-default-event') {
              return { id: 'ch-default-event', send: fallbackDefaultSend };
            }
            // Explicit non-sendable channel (e.g. voice or unresolvable)
            return { id: 'ch-voice-explicit' };
          }),
        },
      },
      client: {
        channels: {
          fetch: vi.fn(async () => null),
        },
      },
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      editReply,
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'publish'),
        getString: vi.fn((name: string) => (name === 'event_id' ? eventRow.id : null)),
        getChannel: vi.fn(() => ({ id: 'ch-voice-explicit' })),
      },
    };

    await routeInteraction(interaction as never, ctx);

    expect(fallbackCurrentSend).not.toHaveBeenCalled();
    expect(fallbackDefaultSend).not.toHaveBeenCalled();
    expect(editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringMatching(/kênh văn bản hợp lệ/i),
      }),
    );
  });

  it('initEventSquads cleans orphaned slotIndex > event.partySize even when partySize option is omitted', async () => {
    const eventRow = makeEventRow({ maxPlayers: 12, partySize: 6 });
    const { db, state } = makeMockTeamDb({
      eventRows: [{ ...eventRow }],
    });

    const largeSquads = await initEventSquads(db as never, eventRow.id, {
      squadCount: 2,
      partySize: 8,
    });
    expect(largeSquads.map((s) => s.maxSlots)).toEqual([8, 8]);

    for (let slot = 1; slot <= 8; slot++) {
      state.assignmentRows.push({
        id: `assign-${slot}`,
        eventId: eventRow.id,
        squadId: largeSquads[0]!.id,
        discordUserId: `u-slot-${slot}`,
        slotIndex: slot,
        isLeader: slot === 1,
        assignedBy: 'officer-1',
        assignedAt: new Date(),
      });
    }
    expect(state.assignmentRows).toHaveLength(8);

    // Re-init omitting partySize -> shrinks back to event.partySize (6) and must clean slots 7 & 8
    const shrunkSquads = await initEventSquads(db as never, eventRow.id);
    expect(shrunkSquads.map((s) => s.maxSlots)).toEqual([6, 6]);
    expect(state.assignmentRows.map((a) => a.slotIndex)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
