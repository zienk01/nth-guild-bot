import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import ExcelJS from 'exceljs';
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
} from '@nth/db';
import { createLogger, loadEnv, type AppEnv } from '@nth/shared';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';
import { routeInteraction } from '../src/events/interactionCreate.js';
import { createCommandRegistry } from '../src/commands/index.js';
import {
  buildEventTabName,
  callWithBackoff,
  createSheetsSyncManager,
  resolveMainSheetEvent,
  SheetsSyncManager,
  syncGuildToGoogleSheets,
  type GoogleSheetsApiLike,
} from '../src/services/sheets-sync.service.js';
import {
  buildGuildWorkbookBuffer,
  loadGuildExportSnapshot,
  type GuildExportSnapshot,
} from '../src/services/excel-export.service.js';
import type { BotContext } from '../src/types.js';

function makeTestEnv(): AppEnv {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'debug',
    DISCORD_TOKEN: 'test-token',
    DISCORD_CLIENT_ID: '1234567890',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/nth',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'bong-ngoo@nth-project.iam.gserviceaccount.com',
    GOOGLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nTEST\\n-----END PRIVATE KEY-----\\n',
    DEBUG_HTTP_HOST: '127.0.0.1',
    DEBUG_HTTP_PORT: '0',
  });
}

function makeExportSnapshot(): GuildExportSnapshot {
  return {
    guildId: 'g1',
    guildName: 'Nghịch Thủy Hàn',
    seasonKey: '2026-12',
    exportedAt: new Date('2026-12-19T13:00:00.000Z'),
    overview: {
      totalProfiles: 2,
      activeProfilesCount: 2,
      fourWeekBcAttendancePct: 85.5,
      completedBcCount: 4,
      bcWins: 3,
      bcLosses: 1,
      bcDraws: 0,
      bcWinRatePct: 75,
      totalCompletedEvents: 5,
      totalWins: 4,
      totalLosses: 1,
      totalDraws: 0,
      classBreakdown: [
        { code: 'to_van', nameVi: 'Tố Vấn', roleGroup: 'HEALER', count: 1, pct: 50 },
        { code: 'thiet_y', nameVi: 'Thiết Y', roleGroup: 'TANK', count: 1, pct: 50 },
      ],
      dormantMembers: [
        {
          discordUserId: 'u99',
          ign: 'NguDong',
          classNameVi: 'Thần Tương',
          combatPower: 145_000,
          consecutiveMisses: 3,
        },
      ],
    },
    leaderboard: [
      {
        rank: 1,
        discordUserId: 'u1',
        ign: 'Bổng Ngoo',
        primaryClassNameVi: 'Tố Vấn',
        combatPower: 192_000,
        bcCount: 3,
        scrimCount: 2,
        benchCount: 0,
        noShowCount: 0,
        earnedPoints: 45,
        adjustmentPoints: 5,
        redeemedPoints: 10,
        spendablePoints: 35,
        attendanceRatePct: 100,
      },
      {
        rank: 2,
        discordUserId: 'u2',
        ign: 'Thiết Kỵ',
        primaryClassNameVi: 'Thiết Y',
        combatPower: 185_000,
        bcCount: 2,
        scrimCount: 1,
        benchCount: 1,
        noShowCount: 0,
        earnedPoints: 30,
        adjustmentPoints: 0,
        redeemedPoints: 0,
        spendablePoints: 30,
        attendanceRatePct: 80,
      },
    ],
    mainEvent: {
      eventId: '11111111-2222-3333-4444-555555555555',
      tabName: 'Tran_20-12_111111',
      title: 'Bang Chiến Thứ 7 vs Thiên Long',
      eventType: 'BANG_CHIEN_60',
      status: 'OPEN',
      startAt: new Date('2026-12-20T13:00:00.000Z'),
      opponentName: 'Thiên Long',
      maxPlayers: 60,
      partySize: 6,
      pinnedToMainSheet: true,
      rows: [
        {
          squadIndex: 1,
          squadName: 'Tổ Đội 1',
          laneRole: 'OFFENSE',
          slotIndex: 1,
          isLeader: true,
          signupStatus: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          discordUserId: 'u1',
          ign: 'Bổng Ngoo',
          classNameVi: 'Tố Vấn',
          roleGroup: 'HEALER',
          combatPower: 192_000,
          note: null,
        },
        {
          squadIndex: null,
          squadName: 'Dự bị / Chưa xếp tổ',
          laneRole: null,
          slotIndex: null,
          isLeader: false,
          signupStatus: 'BENCH',
          attendanceStatus: 'PENDING',
          discordUserId: 'u2',
          ign: 'Thiết Kỵ',
          classNameVi: 'Thiết Y',
          roleGroup: 'TANK',
          combatPower: 185_000,
          note: 'Sẵn sàng vào khi thiếu tank',
        },
      ],
    },
    eventTabs: [],
    ledger: [
      {
        createdAt: new Date('2026-12-19T12:30:00.000Z'),
        seasonKey: '2026-12',
        eventId: '11111111-2222-3333-4444-555555555555',
        eventTitle: 'Bang Chiến Thứ 7 vs Thiên Long',
        discordUserId: 'u1',
        ign: 'Bổng Ngoo',
        category: 'BANG_CHIEN',
        deltaPoints: 10,
        reason: 'Điểm danh Voice: Bang Chiến Thứ 7 vs Thiên Long',
        grantedBy: 'officer-1',
        grantedByIgn: 'Chỉ Huy',
      },
      {
        createdAt: new Date('2026-12-19T12:40:00.000Z'),
        seasonKey: '2026-12',
        eventId: null,
        eventTitle: null,
        discordUserId: 'u1',
        ign: 'Bổng Ngoo',
        category: 'REDEEM',
        deltaPoints: -10,
        reason: 'Đổi rương trang bị',
        grantedBy: 'officer-1',
        grantedByIgn: 'Chỉ Huy',
      },
    ],
  };
}

interface MockExportDbState {
  guildRows: Array<Record<string, unknown>>;
  classRows: Array<Record<string, unknown>>;
  profileRows: Array<Record<string, unknown>>;
  eventRows: Array<Record<string, unknown>>;
  signupRows: Array<Record<string, unknown>>;
  squadRows: Array<Record<string, unknown>>;
  assignmentRows: Array<Record<string, unknown>>;
  ledgerRows: Array<Record<string, unknown>>;
}

function makeMockExportDb(initial: Partial<MockExportDbState> = {}) {
  const state: MockExportDbState = {
    guildRows: initial.guildRows ?? [
      {
        guildId: 'g1',
        name: 'Nghịch Thủy Hàn',
        timezone: 'Asia/Ho_Chi_Minh',
        activeSeasonKey: '2026-12',
        guildMasterRoleId: 'gm-role',
        officerRoleId: 'off-role',
        memberRoleId: 'member-role',
        defaultEventChannelId: 'ch-1',
        welcomeChannelId: null,
        pointRules: { bangChien: 10, scrim: 5, bench: 5, excused: 0, noShow: -5 },
        googleSheetId: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
        sheetSyncEnabled: true,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    ],
    classRows: initial.classRows ?? [
      {
        id: 'cls-tv',
        guildId: 'g1',
        code: 'to_van',
        nameVi: 'Tố Vấn',
        roleGroup: 'HEALER',
        appEmojiId: null,
        emojiMarkup: '🌸',
        logoUrl: null,
        colorHex: '#EC4899',
        sortOrder: 6,
        isActive: true,
      },
      {
        id: 'cls-ty',
        guildId: 'g1',
        code: 'thiet_y',
        nameVi: 'Thiết Y',
        roleGroup: 'TANK',
        appEmojiId: null,
        emojiMarkup: '🛡️',
        logoUrl: null,
        colorHex: '#C89B3C',
        sortOrder: 1,
        isActive: true,
      },
    ],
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
        const makeResult = (filtered: Array<Record<string, unknown>>) => {
          const promise = Promise.resolve(filtered) as Promise<typeof filtered> & {
            limit: (n: number) => Promise<typeof filtered>;
            orderBy: () => Promise<typeof filtered> & {
              limit: (n: number) => Promise<typeof filtered>;
            };
          };
          promise.limit = vi.fn(async (n: number) => filtered.slice(0, n));
          promise.orderBy = vi.fn(() => {
            const ordered = Promise.resolve(filtered) as Promise<typeof filtered> & {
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
  };

  return { db, state };
}

function makeMember(roleIds: string[] = ['member-role']) {
  const roleMap = new Map(roleIds.map((id) => [id, { id }]));
  return {
    roles: { cache: roleMap },
    permissions: {
      has: vi.fn((_perm: bigint) => false),
    },
  };
}

describe('Google Sheets Debounced Sync & Excel Export', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('coalesces 60 rapid schedule calls into exactly 1 batch sync after 4,000ms debounce window', async () => {
    vi.useFakeTimers();
    const diagnostics = new RuntimeDiagnostics();
    const syncFn = vi.fn().mockResolvedValue(undefined);
    const mgr = new SheetsSyncManager({
      debounceMs: 4000,
      performSync: syncFn,
      diagnostics,
    });

    for (let i = 0; i < 60; i++) {
      mgr.schedule('g1', 'evt-bc');
    }

    expect(syncFn).not.toHaveBeenCalled();
    expect(diagnostics.snapshot().subsystems.sheets.pendingGuilds).toBe(1);

    await vi.advanceTimersByTimeAsync(3900);
    expect(syncFn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(200);
    expect(syncFn).toHaveBeenCalledTimes(1);
    expect(syncFn).toHaveBeenCalledWith('g1', new Set(['evt-bc']));
    expect(diagnostics.snapshot().subsystems.sheets).toMatchObject({
      enabled: true,
      pendingGuilds: 0,
      lastError: null,
    });
    expect(diagnostics.snapshot().subsystems.sheets.lastSyncAt).not.toBeNull();
    mgr.stop();
  });

  it('enforces in-flight mutex and runs one follow-up pass when new changes arrive mid-flush', async () => {
    let resolveFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });

    const calls: Array<{ guildId: string; eventIds: string[] }> = [];
    let callIndex = 0;
    const performSync = vi.fn(async (guildId: string, eventIds: Set<string>) => {
      callIndex += 1;
      calls.push({ guildId, eventIds: [...eventIds].sort() });
      if (callIndex === 1) {
        await firstGate;
      }
    });

    const mgr = new SheetsSyncManager({ debounceMs: 4000, performSync });
    mgr.schedule('g1', 'evt-1');
    const flushPromise = mgr.flushNow('g1');

    // Wait microtask so pass 1 starts
    await Promise.resolve();
    expect(performSync).toHaveBeenCalledTimes(1);

    // Rapid clicks during active flush must coalesce into 1 follow-up pass, not run concurrently
    mgr.schedule('g1', 'evt-2');
    mgr.schedule('g1', 'evt-3');
    mgr.schedule('g1', 'evt-2');
    expect(performSync).toHaveBeenCalledTimes(1);

    resolveFirst();
    await flushPromise;

    expect(performSync).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([
      { guildId: 'g1', eventIds: ['evt-1'] },
      { guildId: 'g1', eventIds: ['evt-2', 'evt-3'] },
    ]);
    mgr.stop();
  });

  it('retries HTTP 429 and 503 with exponential backoff and never retries 400 or 403', async () => {
    const fn429 = vi
      .fn()
      .mockRejectedValueOnce({ code: 429 })
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValueOnce({ response: { status: 429 } })
      .mockResolvedValueOnce('ok');

    const okResult = await callWithBackoff(fn429, { retries: 4, baseMs: 1, maxJitterMs: 1 });
    expect(okResult).toBe('ok');
    expect(fn429).toHaveBeenCalledTimes(4);

    const fn400 = vi.fn().mockRejectedValue({ code: 400, message: 'Bad Request' });
    await expect(callWithBackoff(fn400, { retries: 3, baseMs: 1 })).rejects.toMatchObject({
      code: 400,
    });
    expect(fn400).toHaveBeenCalledTimes(1);

    const fn403 = vi.fn().mockRejectedValue({ response: { status: 403 }, message: 'Forbidden' });
    await expect(callWithBackoff(fn403, { retries: 3, baseMs: 1 })).rejects.toMatchObject({
      message: 'Forbidden',
    });
    expect(fn403).toHaveBeenCalledTimes(1);
  });

  it('keeps Doi_Hinh_Chinh bound to pinned event first, then nearest BANG_CHIEN over earlier SCRIM', () => {
    const scrimEarlier = {
      id: 'e1',
      eventType: 'SCRIM',
      startAt: new Date('2026-12-16T13:00:00Z'),
      pinnedToMainSheet: false,
    };
    const bcLater = {
      id: 'e2',
      eventType: 'BANG_CHIEN_60',
      startAt: new Date('2026-12-19T13:00:00Z'),
      pinnedToMainSheet: false,
    };
    const bcFurther = {
      id: 'e3',
      eventType: 'BANG_CHIEN_30',
      startAt: new Date('2026-12-26T13:00:00Z'),
      pinnedToMainSheet: false,
    };

    expect(resolveMainSheetEvent([scrimEarlier, bcFurther, bcLater])?.id).toBe('e2');

    const pinnedScrim = { ...scrimEarlier, pinnedToMainSheet: true };
    expect(resolveMainSheetEvent([pinnedScrim, bcLater])?.id).toBe('e1');

    expect(resolveMainSheetEvent([scrimEarlier])?.id).toBe('e1');
    expect(resolveMainSheetEvent([])).toBeNull();
  });

  it('formats buildEventTabName with Vietnam UTC+7 date and 6-char safe ID suffix', () => {
    expect(
      buildEventTabName({
        id: '11111111-2222-3333-4444-555555555555',
        startAt: new Date('2026-12-20T13:00:00.000Z'),
      }),
    ).toBe('Tran_20-12_111111');

    // 19:00 UTC is 02:00 next day in UTC+7
    expect(
      buildEventTabName({
        id: 'abcdef99-0000-0000-0000-000000000000',
        startAt: new Date('2026-12-20T19:00:00.000Z'),
      }),
    ).toBe('Tran_21-12_abcdef');
  });

  it('auto-creates missing tabs (capped at 10 event tabs) and writes all ranges in 1 spreadsheets.values.batchUpdate', async () => {
    const openEvents = Array.from({ length: 12 }, (_, idx) => ({
      id: `evt-${String(idx + 1).padStart(2, '0')}-aaaa-bbbb-cccc-000000000000`,
      guildId: 'g1',
      eventType: idx === 5 ? 'BANG_CHIEN_60' : 'SCRIM',
      title: `Sự kiện #${idx + 1}`,
      description: null,
      opponentName: idx === 5 ? 'Thiên Long' : 'Giao hữu',
      matchResult: 'PENDING',
      startAt: new Date(Date.UTC(2026, 11, 15 + idx, 13, 0, 0)),
      maxPlayers: idx === 5 ? 60 : 30,
      partySize: 6,
      channelId: 'ch-1',
      messageId: `msg-${idx}`,
      voiceChannelIds: [],
      voiceCategoryId: null,
      pinnedToMainSheet: false,
      discordScheduledEventId: null,
      status: 'OPEN',
      recurrenceCron: null,
      remindBeforeMins: 60,
      reminderSent: false,
      createdBy: 'officer-1',
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
    }));

    const { db } = makeMockExportDb({
      eventRows: openEvents,
      profileRows: [
        {
          id: 'prof-1',
          guildId: 'g1',
          discordUserId: 'u1',
          ign: 'Bổng Ngoo',
          primaryClassId: 'cls-tv',
          secondaryClassId: null,
          combatPower: 192_000,
          updatedAt: new Date(),
        },
      ],
      signupRows: [
        {
          id: 'sig-1',
          eventId: openEvents[5]!.id,
          discordUserId: 'u1',
          classId: 'cls-tv',
          status: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          note: null,
          combatPowerSnapshot: 192_000,
          signedAt: new Date('2026-12-10T10:00:00.000Z'),
          updatedAt: new Date('2026-12-10T10:00:00.000Z'),
        },
      ],
    });

    const batchUpdateSheetCalls: Array<Record<string, unknown>> = [];
    const valuesBatchUpdateCalls: Array<Record<string, unknown>> = [];
    const valuesBatchClearCalls: Array<Record<string, unknown>> = [];

    const fakeSheetsApi: GoogleSheetsApiLike = {
      spreadsheets: {
        get: vi.fn(async () => ({
          data: {
            sheets: [{ properties: { sheetId: 0, title: 'Tong_Quan_Bang' } }],
          },
        })),
        batchUpdate: vi.fn(async (params) => {
          batchUpdateSheetCalls.push(params as unknown as Record<string, unknown>);
          return { data: {} };
        }),
        values: {
          batchClear: vi.fn(async (params) => {
            valuesBatchClearCalls.push(params as unknown as Record<string, unknown>);
            return { data: {} };
          }),
          batchUpdate: vi.fn(async (params) => {
            valuesBatchUpdateCalls.push(params as unknown as Record<string, unknown>);
            return { data: {} };
          }),
        },
      },
    };

    const result = await syncGuildToGoogleSheets({
      db: db as never,
      guildId: 'g1',
      sheetsApi: fakeSheetsApi,
    });

    expect(result.skipped).toBe(false);
    expect(result.tabCount).toBe(14); // 4 core tabs + max 10 event tabs
    expect(batchUpdateSheetCalls).toHaveLength(1);
    const createdTitles = (
      batchUpdateSheetCalls[0]!.requestBody as {
        requests: Array<{ addSheet?: { properties?: { title?: string } } }>;
      }
    ).requests
      .map((r) => r.addSheet?.properties?.title)
      .filter(Boolean);
    // Tong_Quan_Bang already existed -> 3 remaining core tabs + 10 event tabs = 13 created
    expect(createdTitles).toHaveLength(13);
    expect(createdTitles).toContain('Bang_Tich_Diem');
    expect(createdTitles).toContain('Doi_Hinh_Chinh');
    expect(createdTitles).toContain('Lich_Su_Giao_Dich');
    expect(createdTitles.filter((t) => t?.startsWith('Tran_'))).toHaveLength(10);

    expect(valuesBatchClearCalls).toHaveLength(1);
    expect(valuesBatchUpdateCalls).toHaveLength(1);

    const writtenData = (
      valuesBatchUpdateCalls[0]!.requestBody as {
        data: Array<{ range: string; values: unknown[][] }>;
      }
    ).data;
    const doiHinhChinh = writtenData.find((d) => d.range.startsWith("'Doi_Hinh_Chinh'!"));
    expect(doiHinhChinh).toBeDefined();
    // Bound to Sự kiện #6 (BANG_CHIEN_60), NOT Sự kiện #1 (earlier SCRIM)
    expect(JSON.stringify(doiHinhChinh!.values)).toContain('Sự kiện #6');
    expect(JSON.stringify(doiHinhChinh!.values)).toContain('Bổng Ngoo');
  });

  it('generates a valid 4-sheet styled .xlsx Buffer readable by ExcelJS strictly in RAM', async () => {
    const snapshot = makeExportSnapshot();
    const buf = await buildGuildWorkbookBuffer(snapshot);

    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.byteLength).toBeGreaterThan(1000);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);

    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Tong_Quan_Bang',
      'Bang_Tich_Diem',
      'Doi_Hinh_Chinh',
      'Lich_Su_Giao_Dich',
    ]);

    for (const ws of wb.worksheets) {
      expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
      const headerRow = ws.getRow(1);
      expect(headerRow.getCell(1).font?.bold).toBe(true);
      expect(headerRow.getCell(1).font?.color?.argb).toBe('FFFFFFFF');
      expect(headerRow.getCell(1).fill).toMatchObject({
        type: 'pattern',
        pattern: 'solid',
      });
      expect(ws.getColumn(1).width).toBeGreaterThanOrEqual(12);
    }

    const leaderboardSheet = wb.getWorksheet('Bang_Tich_Diem')!;
    expect(leaderboardSheet.getRow(1).values).toEqual(
      expect.arrayContaining(['STT', 'IGN', 'Điểm chuyên cần', 'Số dư khả dụng']),
    );
    expect(leaderboardSheet.getRow(2).values).toEqual(
      expect.arrayContaining([1, 'Bổng Ngoo', 45, 35]),
    );

    const rosterSheet = wb.getWorksheet('Doi_Hinh_Chinh')!;
    expect(rosterSheet.getRow(2).values).toEqual(
      expect.arrayContaining(['Bang Chiến Thứ 7 vs Thiên Long', 'Tổ Đội 1', 'Bổng Ngoo', 'Tố Vấn']),
    );

    const ledgerSheet = wb.getWorksheet('Lich_Su_Giao_Dich')!;
    expect(ledgerSheet.getRow(2).values).toEqual(
      expect.arrayContaining(['2026-12', 'Bổng Ngoo', 10]),
    );
  });

  it('loads guild export snapshot from DB tables with dual-metric points, squad order, and dormant detection', async () => {
    const { db } = makeMockExportDb({
      profileRows: [
        {
          id: 'p1',
          guildId: 'g1',
          discordUserId: 'u1',
          ign: 'TiểuTố',
          primaryClassId: 'cls-tv',
          secondaryClassId: null,
          combatPower: 180_000,
          updatedAt: new Date(),
        },
        {
          id: 'p2',
          guildId: 'g1',
          discordUserId: 'u2',
          ign: 'NgủĐông',
          primaryClassId: 'cls-ty',
          secondaryClassId: null,
          combatPower: 160_000,
          updatedAt: new Date(),
        },
      ],
      eventRows: [
        {
          id: 'evt-done-1',
          guildId: 'g1',
          eventType: 'BANG_CHIEN_60',
          title: 'BC Tuần 1',
          opponentName: 'Hắc Long',
          matchResult: 'WIN',
          startAt: new Date('2026-12-01T13:00:00.000Z'),
          maxPlayers: 60,
          partySize: 6,
          pinnedToMainSheet: false,
          status: 'COMPLETED',
        },
        {
          id: 'evt-done-2',
          guildId: 'g1',
          eventType: 'BANG_CHIEN_60',
          title: 'BC Tuần 2',
          opponentName: 'Bạch Hổ',
          matchResult: 'WIN',
          startAt: new Date('2026-12-05T13:00:00.000Z'),
          maxPlayers: 60,
          partySize: 6,
          pinnedToMainSheet: false,
          status: 'COMPLETED',
        },
        {
          id: 'evt-done-3',
          guildId: 'g1',
          eventType: 'BANG_CHIEN_60',
          title: 'BC Tuần 3',
          opponentName: 'Thanh Long',
          matchResult: 'LOSS',
          startAt: new Date('2026-12-10T13:00:00.000Z'),
          maxPlayers: 60,
          partySize: 6,
          pinnedToMainSheet: false,
          status: 'COMPLETED',
        },
        {
          id: 'evt-open-bc',
          guildId: 'g1',
          eventType: 'BANG_CHIEN_60',
          title: 'BC Tuần 4',
          opponentName: 'Chu Tước',
          matchResult: 'PENDING',
          startAt: new Date('2026-12-20T13:00:00.000Z'),
          maxPlayers: 60,
          partySize: 6,
          pinnedToMainSheet: false,
          status: 'OPEN',
        },
      ],
      signupRows: [
        {
          id: 's1',
          eventId: 'evt-done-1',
          discordUserId: 'u1',
          classId: 'cls-tv',
          status: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          note: null,
          combatPowerSnapshot: 180_000,
          signedAt: new Date(),
        },
        {
          id: 's2',
          eventId: 'evt-done-2',
          discordUserId: 'u1',
          classId: 'cls-tv',
          status: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          note: null,
          combatPowerSnapshot: 180_000,
          signedAt: new Date(),
        },
        {
          id: 's3',
          eventId: 'evt-done-3',
          discordUserId: 'u1',
          classId: 'cls-tv',
          status: 'CONFIRMED',
          attendanceStatus: 'PRESENT',
          note: null,
          combatPowerSnapshot: 180_000,
          signedAt: new Date(),
        },
        {
          id: 's4',
          eventId: 'evt-open-bc',
          discordUserId: 'u1',
          classId: 'cls-tv',
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 180_000,
          signedAt: new Date(),
        },
      ],
      squadRows: [
        {
          id: 'sq-1',
          eventId: 'evt-open-bc',
          squadIndex: 1,
          name: 'Tổ Đội 1',
          laneRole: 'OFFENSE',
          maxSlots: 6,
        },
      ],
      assignmentRows: [
        {
          id: 'as-1',
          eventId: 'evt-open-bc',
          squadId: 'sq-1',
          discordUserId: 'u1',
          slotIndex: 1,
          isLeader: true,
          assignedBy: 'officer-1',
          assignedAt: new Date(),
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
          grantedBy: 'officer-1',
          createdAt: new Date('2026-12-01T15:00:00.000Z'),
        },
        {
          id: 'l2',
          guildId: 'g1',
          discordUserId: 'u1',
          eventId: null,
          seasonKey: '2026-12',
          deltaPoints: -4,
          category: 'REDEEM',
          reason: 'Đổi quà',
          grantedBy: 'officer-1',
          createdAt: new Date('2026-12-02T15:00:00.000Z'),
        },
      ],
    });

    const snapshot = await loadGuildExportSnapshot(db as never, 'g1');
    expect(snapshot.seasonKey).toBe('2026-12');
    expect(snapshot.mainEvent?.eventId).toBe('evt-open-bc');
    expect(snapshot.mainEvent?.rows[0]).toMatchObject({
      ign: 'TiểuTố',
      squadIndex: 1,
      isLeader: true,
    });
    expect(snapshot.leaderboard[0]).toMatchObject({
      discordUserId: 'u1',
      earnedPoints: 10,
      redeemedPoints: 4,
      spendablePoints: 6,
    });
    expect(snapshot.overview.dormantMembers.map((m) => m.discordUserId)).toEqual(['u2']);
    expect(snapshot.overview.bcWins).toBe(2);
    expect(snapshot.overview.bcLosses).toBe(1);
  });

  it('enforces OFFICER RBAC on /export and executes /export excel & /export sync-sheet', async () => {
    const { db } = makeMockExportDb({
      profileRows: [
        {
          id: 'p1',
          guildId: 'g1',
          discordUserId: 'u1',
          ign: 'TiểuTố',
          primaryClassId: 'cls-tv',
          secondaryClassId: null,
          combatPower: 180_000,
          updatedAt: new Date(),
        },
      ],
    });
    const registry = createCommandRegistry();
    expect(registry.commands.has('export')).toBe(true);

    const flushNow = vi.fn(async () => undefined);
    const ctx: BotContext = {
      env: makeTestEnv(),
      db: db as never,
      dbPing: async () => 3,
      logger: createLogger('export-test', { writeToFile: false, level: 'debug' }),
      diagnostics: new RuntimeDiagnostics(),
      commands: registry.commands,
      buttonHandlers: registry.buttonHandlers,
      selectHandlers: registry.selectHandlers,
      modalHandlers: registry.modalHandlers,
      sheetsSync: {
        schedule: vi.fn(),
        flushNow,
      },
    };

    // MEMBER blocked
    const memberReply = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'exp-blocked',
        guildId: 'g1',
        guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
        user: { id: 'u-member' },
        commandName: 'export',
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
        reply: memberReply,
        options: { getSubcommand: vi.fn(() => 'excel') },
      } as never,
      ctx,
    );
    expect(memberReply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    // OFFICER /export excel
    const excelEditReply = vi.fn(async () => undefined);
    const excelCmd = {
      id: 'exp-excel',
      guildId: 'g1',
      guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
      user: { id: 'officer-1' },
      commandName: 'export',
      member: makeMember(['off-role']),
      replied: false,
      deferred: false,
      ephemeral: true,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      deferReply: vi.fn(async function (this: { deferred: boolean }) {
        this.deferred = true;
      }),
      editReply: excelEditReply,
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'excel'),
        getString: vi.fn(() => null),
      },
    };
    await routeInteraction(excelCmd as never, ctx);
    expect(excelCmd.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(excelEditReply).toHaveBeenCalledTimes(1);
    const editPayload = excelEditReply.mock.calls[0]?.[0] as {
      files: Array<{ name: string; attachment: Buffer }>;
    };
    expect(editPayload.files).toHaveLength(1);
    expect(editPayload.files[0]!.name).toBe('nth-bang-chien-2026-12.xlsx');
    expect(Buffer.isBuffer(editPayload.files[0]!.attachment)).toBe(true);

    // OFFICER /export sync-sheet
    const syncEditReply = vi.fn(async () => undefined);
    const syncCmd = {
      ...excelCmd,
      id: 'exp-sync',
      deferred: false,
      editReply: syncEditReply,
      options: {
        getSubcommand: vi.fn(() => 'sync-sheet'),
      },
    };
    await routeInteraction(syncCmd as never, ctx);
    expect(flushNow).toHaveBeenCalledWith('g1');
    expect(syncEditReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );
    const syncEmbedJson = JSON.stringify(
      (syncEditReply.mock.calls[0]?.[0] as { embeds: Array<{ toJSON: () => unknown }> }).embeds[0]!.toJSON(),
    );
    expect(syncEmbedJson).toContain(
      'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
    );
  });

  it('prunes excess stale Tran_* tabs beyond 10 while preserving custom user tabs and resets pendingGuilds on flush failure', async () => {
    const diagnostics = new RuntimeDiagnostics();
    let rejectSync!: (err: Error) => void;
    const syncGate = new Promise<void>((_res, rej) => {
      rejectSync = rej;
    });

    const mgr = new SheetsSyncManager({
      debounceMs: 4000,
      diagnostics,
      performSync: vi.fn(async () => syncGate),
    });

    mgr.schedule('g1', 'e1');
    const flushPromise = mgr.flushNow('g1');
    await Promise.resolve();
    mgr.schedule('g1', 'e2');
    rejectSync(new Error('403 Forbidden'));
    await expect(flushPromise).rejects.toThrow('403 Forbidden');
    expect(diagnostics.snapshot().subsystems.sheets).toMatchObject({
      pendingGuilds: 0,
      lastError: '403 Forbidden',
    });
    mgr.stop();

    const { db } = makeMockExportDb({
      eventRows: [
        {
          id: 'new111-0000-0000-0000-000000000000',
          guildId: 'g1',
          eventType: 'BANG_CHIEN_60',
          title: 'Trận mới',
          opponentName: null,
          matchResult: 'PENDING',
          startAt: new Date('2026-12-25T13:00:00.000Z'),
          maxPlayers: 60,
          partySize: 6,
          pinnedToMainSheet: false,
          status: 'OPEN',
        },
      ],
    });

    const batchUpdateCalls: Array<Record<string, unknown>> = [];
    const existingTranTabs = Array.from({ length: 10 }, (_, idx) => ({
      properties: { sheetId: 100 + idx, title: `Tran_01-12_old00${idx}` },
    }));
    const fakeSheetsApi: GoogleSheetsApiLike = {
      spreadsheets: {
        get: vi.fn(async () => ({
          data: {
            sheets: [
              { properties: { sheetId: 0, title: 'GhiChu_Rieng' } },
              { properties: { sheetId: 1, title: 'Tong_Quan_Bang' } },
              { properties: { sheetId: 2, title: 'Bang_Tich_Diem' } },
              { properties: { sheetId: 3, title: 'Doi_Hinh_Chinh' } },
              { properties: { sheetId: 4, title: 'Lich_Su_Giao_Dich' } },
              ...existingTranTabs,
            ],
          },
        })),
        batchUpdate: vi.fn(async (params) => {
          batchUpdateCalls.push(params as unknown as Record<string, unknown>);
          return { data: {} };
        }),
        values: {
          batchUpdate: vi.fn(async () => ({ data: {} })),
        },
      },
    };

    const res = await syncGuildToGoogleSheets({
      db: db as never,
      guildId: 'g1',
      sheetsApi: fakeSheetsApi,
    });

    expect(res.prunedTabs).toEqual(['Tran_01-12_old000']);
    expect(res.createdTabs).toEqual(['Tran_25-12_new111']);
    expect(batchUpdateCalls).toHaveLength(1);
    const reqs = (batchUpdateCalls[0]!.requestBody as { requests: Array<Record<string, unknown>> })
      .requests;
    expect(reqs[0]).toEqual({ deleteSheet: { sheetId: 100 } });
    expect(reqs[1]).toMatchObject({
      addSheet: { properties: { title: 'Tran_25-12_new111' } },
    });
  });

  it('supports /export excel season & event_id overrides and event autocomplete', async () => {
    const { db } = makeMockExportDb({
      eventRows: [
        {
          id: 'evt-scrim-1111',
          guildId: 'g1',
          eventType: 'SCRIM',
          title: 'Scrim Thứ 4',
          opponentName: 'Lãng Khách',
          matchResult: 'PENDING',
          startAt: new Date('2026-12-16T13:00:00.000Z'),
          maxPlayers: 30,
          partySize: 6,
          pinnedToMainSheet: false,
          status: 'OPEN',
        },
      ],
      ledgerRows: [
        {
          id: 'l-old',
          guildId: 'g1',
          discordUserId: 'u1',
          eventId: null,
          seasonKey: '2026-11',
          deltaPoints: 20,
          category: 'BONUS',
          reason: 'Mùa trước',
          grantedBy: 'officer-1',
          createdAt: new Date('2026-11-15T10:00:00.000Z'),
        },
      ],
    });
    const registry = createCommandRegistry();
    const ctx: BotContext = {
      env: makeTestEnv(),
      db: db as never,
      dbPing: async () => 2,
      logger: createLogger('export-ac-test', { writeToFile: false, level: 'debug' }),
      diagnostics: new RuntimeDiagnostics(),
      commands: registry.commands,
      buttonHandlers: registry.buttonHandlers,
      selectHandlers: registry.selectHandlers,
      modalHandlers: registry.modalHandlers,
    };

    const respond = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'exp-ac-1',
        guildId: 'g1',
        user: { id: 'officer-1' },
        commandName: 'export',
        isChatInputCommand: () => false,
        isAutocomplete: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        options: {
          getFocused: () => ({ name: 'event_id', value: 'scrim' }),
        },
        respond,
      } as never,
      ctx,
    );
    expect(respond).toHaveBeenCalledWith([
      expect.objectContaining({ value: 'evt-scrim-1111' }),
    ]);

    const editReply = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'exp-excel-override',
        guildId: 'g1',
        guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
        user: { id: 'officer-1' },
        commandName: 'export',
        member: makeMember(['off-role']),
        replied: false,
        deferred: false,
        ephemeral: true,
        isChatInputCommand: () => true,
        isAutocomplete: () => false,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isMessageComponent: () => false,
        deferReply: vi.fn(async function (this: { deferred: boolean }) {
          this.deferred = true;
        }),
        editReply,
        reply: vi.fn(async () => undefined),
        followUp: vi.fn(async () => undefined),
        options: {
          getSubcommand: vi.fn(() => 'excel'),
          getString: vi.fn((name: string) => {
            if (name === 'season') return '2026-11';
            if (name === 'event_id') return 'evt-scrim';
            return null;
          }),
        },
      } as never,
      ctx,
    );

    const payload = editReply.mock.calls[0]?.[0] as {
      files: Array<{ name: string; attachment: Buffer }>;
    };
    expect(payload.files[0]!.name).toBe('nth-bang-chien-2026-11.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(payload.files[0]!.attachment as never);
    expect(wb.getWorksheet('Doi_Hinh_Chinh')!.getRow(2).values).toEqual(
      expect.arrayContaining(['Scrim Thứ 4']),
    );
    expect(wb.getWorksheet('Lich_Su_Giao_Dich')!.getRow(2).values).toEqual(
      expect.arrayContaining(['2026-11', 20]),
    );
  });

  it('writes with valueInputOption RAW and preserves exact 18-digit Discord snowflake IDs, YYYY-MM season keys, and unmutated strings', async () => {
    const snowflakeUser = '123456789012345678';
    const snowflakeOfficer = '987654321098765432';
    const { db } = makeMockExportDb({
      profileRows: [
        {
          id: 'p-sf',
          guildId: 'g1',
          discordUserId: snowflakeUser,
          ign: '=BổngNgoo',
          primaryClassId: 'cls-tv',
          secondaryClassId: null,
          combatPower: 205_000,
          updatedAt: new Date(),
        },
      ],
      eventRows: [
        {
          id: 'evt-raw-1111-2222-3333-444444444444',
          guildId: 'g1',
          eventType: 'BANG_CHIEN_60',
          title: 'Bang Chiến Tuần RAW',
          opponentName: null,
          matchResult: 'PENDING',
          startAt: new Date('2026-12-20T13:00:00.000Z'),
          maxPlayers: 60,
          partySize: 6,
          pinnedToMainSheet: false,
          status: 'OPEN',
        },
      ],
      signupRows: [
        {
          id: 's-sf',
          eventId: 'evt-raw-1111-2222-3333-444444444444',
          discordUserId: snowflakeUser,
          classId: 'cls-tv',
          status: 'CONFIRMED',
          attendanceStatus: 'PENDING',
          note: null,
          combatPowerSnapshot: 205_000,
          signedAt: new Date('2026-12-12T10:00:00.000Z'),
        },
      ],
      ledgerRows: [
        {
          id: 'l-sf',
          guildId: 'g1',
          discordUserId: snowflakeUser,
          eventId: 'evt-raw-1111-2222-3333-444444444444',
          seasonKey: '2026-12',
          deltaPoints: 10,
          category: 'BANG_CHIEN',
          reason: '+10 MVP',
          grantedBy: snowflakeOfficer,
          createdAt: new Date('2026-12-12T12:00:00.000Z'),
        },
      ],
    });

    const valuesBatchUpdate = vi.fn(async () => ({ data: {} }));
    const fakeSheetsApi: GoogleSheetsApiLike = {
      spreadsheets: {
        get: vi.fn(async () => ({
          data: {
            sheets: [
              { properties: { sheetId: 1, title: 'Tong_Quan_Bang' } },
              { properties: { sheetId: 2, title: 'Bang_Tich_Diem' } },
              { properties: { sheetId: 3, title: 'Doi_Hinh_Chinh' } },
              { properties: { sheetId: 4, title: 'Lich_Su_Giao_Dich' } },
              { properties: { sheetId: 5, title: 'Tran_20-12_evt-ra' } },
            ],
          },
        })),
        batchUpdate: vi.fn(async () => ({ data: {} })),
        values: {
          batchClear: vi.fn(async () => ({ data: {} })),
          batchUpdate: valuesBatchUpdate,
        },
      },
    };

    await syncGuildToGoogleSheets({
      db: db as never,
      guildId: 'g1',
      sheetsApi: fakeSheetsApi,
    });

    expect(valuesBatchUpdate).toHaveBeenCalledTimes(1);
    const requestBody = (
      valuesBatchUpdate.mock.calls[0]?.[0] as {
        requestBody: {
          valueInputOption: string;
          data: Array<{ range: string; values: Array<Array<string | number | boolean>> }>;
        };
      }
    ).requestBody;

    expect(requestBody.valueInputOption).toBe('RAW');

    const bangTichDiem = requestBody.data.find((d) => d.range.startsWith("'Bang_Tich_Diem'!"))!;
    expect(bangTichDiem.values[1]).toEqual(
      expect.arrayContaining(['=BổngNgoo', snowflakeUser, 10]),
    );

    const doiHinhChinh = requestBody.data.find((d) => d.range.startsWith("'Doi_Hinh_Chinh'!"))!;
    expect(doiHinhChinh.values[1]).toEqual(
      expect.arrayContaining(['=BổngNgoo', snowflakeUser]),
    );

    const lichSu = requestBody.data.find((d) => d.range.startsWith("'Lich_Su_Giao_Dich'!"))!;
    expect(lichSu.values[1]).toEqual(
      expect.arrayContaining(['2026-12', '=BổngNgoo', snowflakeUser, 10, '+10 MVP', snowflakeOfficer]),
    );
  });

  it('does not update diagnostics.sheets.lastSyncAt when sync is skipped', async () => {
    const diagnostics = new RuntimeDiagnostics();
    let skipNext = true;
    const mgr = new SheetsSyncManager({
      debounceMs: 4000,
      diagnostics,
      performSync: vi.fn(async () => ({ skipped: skipNext })),
    });

    await mgr.flushNow('g1');
    expect(diagnostics.snapshot().subsystems.sheets.lastSyncAt).toBeNull();

    // After a real non-skipped sync succeeds, a subsequent skipped pass preserves existing lastSyncAt
    skipNext = false;
    await mgr.flushNow('g1');
    const syncedAt = diagnostics.snapshot().subsystems.sheets.lastSyncAt;
    expect(syncedAt).not.toBeNull();

    skipNext = true;
    await new Promise((r) => setTimeout(r, 15));
    await mgr.flushNow('g1');
    expect(diagnostics.snapshot().subsystems.sheets.lastSyncAt).toBe(syncedAt);
    mgr.stop();

    // End-to-end check with createSheetsSyncManager when guild has sheetSyncEnabled: false
    const disabledDiagnostics = new RuntimeDiagnostics();
    const { db } = makeMockExportDb({
      guildRows: [
        {
          guildId: 'g-disabled',
          name: 'Bang Tắt Sync',
          timezone: 'Asia/Ho_Chi_Minh',
          activeSeasonKey: '2026-12',
          guildMasterRoleId: null,
          officerRoleId: null,
          memberRoleId: null,
          defaultEventChannelId: null,
          welcomeChannelId: null,
          pointRules: { bangChien: 10, scrim: 5, bench: 5, excused: 0, noShow: -5 },
          googleSheetId: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
          sheetSyncEnabled: false,
          createdAt: new Date(),
        },
      ],
    });
    const fakeSheetsApi: GoogleSheetsApiLike = {
      spreadsheets: {
        get: vi.fn(),
        batchUpdate: vi.fn(),
        values: { batchUpdate: vi.fn() },
      },
    };
    const runtimeMgr = createSheetsSyncManager({
      db: db as never,
      env: makeTestEnv(),
      diagnostics: disabledDiagnostics,
      logger: createLogger('skip-sync-test', { writeToFile: false, level: 'debug' }),
      sheetsApi: fakeSheetsApi,
    });

    await runtimeMgr.flushNow('g-disabled');
    expect(fakeSheetsApi.spreadsheets.get).not.toHaveBeenCalled();
    expect(disabledDiagnostics.snapshot().subsystems.sheets.lastSyncAt).toBeNull();
    runtimeMgr.stop();
  });
});
