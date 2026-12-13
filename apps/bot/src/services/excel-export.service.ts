import { asc, eq } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import {
  events,
  eventSignups,
  eventSquads,
  gameClasses,
  guildPointLedger,
  guilds,
  memberProfiles,
  squadAssignments,
  type AppDatabase,
  type EventRow,
  type EventSignupRow,
  type EventSquadRow,
  type EventStatus,
  type SquadAssignmentRow,
} from '@nth/db';
import {
  computeSeasonBalances,
  type AttendanceStatus,
  type EventType,
  type LedgerCategory,
  type RoleGroup,
  type SignupStatus,
} from '@nth/shared';
import { buildEventTabName, resolveMainSheetEvent } from './sheets-sync.service.js';

export const CORE_SHEET_TABS = [
  'Tong_Quan_Bang',
  'Bang_Tich_Diem',
  'Doi_Hinh_Chinh',
  'Lich_Su_Giao_Dich',
] as const;

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const FOUR_WEEKS_MS = 28 * 24 * 60 * 60 * 1000;
const MAX_EVENT_TABS = 10;
const ATTENDANCE_CATEGORIES = new Set<LedgerCategory>(['BANG_CHIEN', 'SCRIM', 'BENCH']);

export type SheetCellValue = string | number | boolean;
export type SheetRowValues = SheetCellValue[];

export interface ExportOverviewSummary {
  totalProfiles: number;
  activeProfilesCount: number;
  fourWeekBcAttendancePct: number | null;
  completedBcCount: number;
  bcWins: number;
  bcLosses: number;
  bcDraws: number;
  bcWinRatePct: number | null;
  totalCompletedEvents: number;
  totalWins: number;
  totalLosses: number;
  totalDraws: number;
  classBreakdown: Array<{
    code: string;
    nameVi: string;
    roleGroup: string;
    count: number;
    pct: number;
  }>;
  dormantMembers: Array<{
    discordUserId: string;
    ign: string | null;
    classNameVi: string | null;
    combatPower: number;
    consecutiveMisses: number;
  }>;
}

export interface ExportLeaderboardEntry {
  rank: number;
  discordUserId: string;
  ign: string | null;
  primaryClassNameVi: string | null;
  combatPower: number;
  bcCount: number;
  scrimCount: number;
  benchCount: number;
  noShowCount: number;
  earnedPoints: number;
  adjustmentPoints: number;
  redeemedPoints: number;
  spendablePoints: number;
  attendanceRatePct: number | null;
}

export interface ExportEventRosterEntry {
  squadIndex: number | null;
  squadName: string;
  laneRole: string | null;
  slotIndex: number | null;
  isLeader: boolean;
  signupStatus: SignupStatus;
  attendanceStatus: AttendanceStatus;
  discordUserId: string;
  ign: string | null;
  classNameVi: string | null;
  roleGroup: RoleGroup | null;
  combatPower: number;
  note: string | null;
}

export interface ExportEventSheetData {
  eventId: string;
  tabName: string;
  title: string;
  eventType: EventType;
  status: EventStatus;
  startAt: Date;
  opponentName: string | null;
  maxPlayers: number;
  partySize: number;
  pinnedToMainSheet: boolean;
  rows: ExportEventRosterEntry[];
}

export interface ExportLedgerEntry {
  createdAt: Date;
  seasonKey: string;
  eventId: string | null;
  eventTitle: string | null;
  discordUserId: string;
  ign: string | null;
  category: LedgerCategory;
  deltaPoints: number;
  reason: string | null;
  grantedBy: string;
  grantedByIgn: string | null;
}

export interface GuildExportSnapshot {
  guildId: string;
  guildName: string;
  seasonKey: string;
  exportedAt: Date;
  overview: ExportOverviewSummary;
  leaderboard: ExportLeaderboardEntry[];
  mainEvent: ExportEventSheetData | null;
  eventTabs: ExportEventSheetData[];
  ledger: ExportLedgerEntry[];
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Format a UTC Date into Vietnam (`UTC+7`) display string `DD/MM/YYYY HH:mm[:ss]`.
 */
export function formatVietnamDateTime(date: Date | string, withSeconds = false): string {
  const vn = new Date(toDate(date).getTime() + VIETNAM_OFFSET_MS);
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = vn.getUTCFullYear();
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const min = String(vn.getUTCMinutes()).padStart(2, '0');
  if (!withSeconds) {
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  }
  const sec = String(vn.getUTCSeconds()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}:${sec}`;
}

function formatPctLabel(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  return `${round1(value).toFixed(1)}%`;
}

function resolveRequestedEvent(allEvents: readonly EventRow[], rawQuery: string): EventRow {
  const query = rawQuery.trim();
  const lower = query.toLowerCase();
  const matched =
    allEvents.find((evt) => evt.id.toLowerCase() === lower) ??
    allEvents.find((evt) => evt.id.toLowerCase().startsWith(lower)) ??
    allEvents.find((evt) => evt.title.trim().toLowerCase() === lower) ??
    allEvents.find((evt) => evt.title.toLowerCase().includes(lower));
  if (!matched) {
    throw new Error(`Không tìm thấy sự kiện khớp với "${rawQuery}".`);
  }
  return matched;
}

const SIGNUP_STATUS_PRIORITY: Record<SignupStatus, number> = {
  CONFIRMED: 0,
  BENCH: 1,
  TENTATIVE: 2,
  ABSENT: 3,
};

const UNASSIGNED_GROUP_LABELS: Record<SignupStatus, string> = {
  CONFIRMED: 'Dự bị / Chưa xếp tổ',
  BENCH: 'Dự bị (Bench)',
  TENTATIVE: 'Vào trễ',
  ABSENT: 'Xin vắng',
};

function deduplicateTabName(baseName: string, usedNames: Set<string>): string {
  if (!usedNames.has(baseName)) {
    usedNames.add(baseName);
    return baseName;
  }
  let suffix = 2;
  while (usedNames.has(`${baseName}_${suffix}`)) {
    suffix += 1;
  }
  const unique = `${baseName}_${suffix}`;
  usedNames.add(unique);
  return unique;
}

/**
 * Load all guild roster, attendance, squad, overview, and ledger data needed for `.xlsx` export
 * and Google Sheets synchronization.
 */
export async function loadGuildExportSnapshot(
  db: AppDatabase,
  guildId: string,
  options?: { seasonKey?: string; eventId?: string },
): Promise<GuildExportSnapshot> {
  const guildQuery = db.select().from(guilds).where(eq(guilds.guildId, guildId));
  const guildRows =
    typeof (guildQuery as { limit?: unknown }).limit === 'function'
      ? await guildQuery.limit(1)
      : await guildQuery;
  const guild = guildRows[0];
  if (!guild) {
    throw new Error('Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước!');
  }

  const targetSeason = options?.seasonKey?.trim() || guild.activeSeasonKey;
  const exportedAt = new Date();

  const classesQuery = db.select().from(gameClasses).where(eq(gameClasses.guildId, guildId));
  const profilesQuery = db.select().from(memberProfiles).where(eq(memberProfiles.guildId, guildId));
  const eventsQuery = db.select().from(events).where(eq(events.guildId, guildId));
  const ledgerQuery = db
    .select()
    .from(guildPointLedger)
    .where(eq(guildPointLedger.guildId, guildId));

  const [rawClasses, profileRows, rawEvents, ledgerRows] = await Promise.all([
    typeof (classesQuery as { orderBy?: unknown }).orderBy === 'function'
      ? classesQuery.orderBy(asc(gameClasses.sortOrder), asc(gameClasses.nameVi))
      : classesQuery,
    profilesQuery,
    typeof (eventsQuery as { orderBy?: unknown }).orderBy === 'function'
      ? eventsQuery.orderBy(asc(events.startAt))
      : eventsQuery,
    ledgerQuery,
  ]);

  const classRows = [...rawClasses].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.nameVi.localeCompare(b.nameVi),
  );
  const eventRows = [...rawEvents].sort(
    (a, b) => toDate(a.startAt).getTime() - toDate(b.startAt).getTime(),
  );

  const openEvents = eventRows.filter(
    (evt) => evt.status === 'OPEN' || evt.status === 'LOCKED',
  );
  const completedEventsDesc = eventRows
    .filter((evt) => evt.status === 'COMPLETED')
    .sort((a, b) => toDate(b.startAt).getTime() - toDate(a.startAt).getTime());

  const activeAndRecentEvents = [...openEvents, ...completedEventsDesc].slice(0, MAX_EVENT_TABS);
  const selectedMainEvent = options?.eventId?.trim()
    ? resolveRequestedEvent(eventRows, options.eventId)
    : resolveMainSheetEvent(openEvents);

  const eventsNeedingRoster = new Map<string, EventRow>();
  for (const evt of activeAndRecentEvents) {
    eventsNeedingRoster.set(evt.id, evt);
  }
  if (selectedMainEvent) {
    eventsNeedingRoster.set(selectedMainEvent.id, selectedMainEvent);
  }

  const eventsNeedingSignups = new Map<string, EventRow>(eventsNeedingRoster);
  for (const evt of completedEventsDesc.slice(0, 30)) {
    eventsNeedingSignups.set(evt.id, evt);
  }

  const signupsByEventId = new Map<string, EventSignupRow[]>();
  const squadsByEventId = new Map<string, EventSquadRow[]>();
  const assignmentsByEventId = new Map<string, SquadAssignmentRow[]>();

  await Promise.all([
    ...[...eventsNeedingSignups.keys()].map(async (evtId) => {
      const q = db.select().from(eventSignups).where(eq(eventSignups.eventId, evtId));
      const rows =
        typeof (q as { orderBy?: unknown }).orderBy === 'function'
          ? await q.orderBy(asc(eventSignups.signedAt))
          : await q;
      signupsByEventId.set(evtId, rows);
    }),
    ...[...eventsNeedingRoster.keys()].map(async (evtId) => {
      const sqQ = db.select().from(eventSquads).where(eq(eventSquads.eventId, evtId));
      const asQ = db.select().from(squadAssignments).where(eq(squadAssignments.eventId, evtId));
      const [squads, assignments] = await Promise.all([
        typeof (sqQ as { orderBy?: unknown }).orderBy === 'function'
          ? sqQ.orderBy(asc(eventSquads.squadIndex))
          : sqQ,
        typeof (asQ as { orderBy?: unknown }).orderBy === 'function'
          ? asQ.orderBy(asc(squadAssignments.slotIndex))
          : asQ,
      ]);
      squadsByEventId.set(evtId, squads);
      assignmentsByEventId.set(evtId, assignments);
    }),
  ]);

  const classById = new Map(classRows.map((c) => [c.id, c]));
  const profileByUserId = new Map(profileRows.map((p) => [p.discordUserId, p]));
  const eventById = new Map(eventRows.map((e) => [e.id, e]));

  // Map eventId -> Set of userIds who actually attended (PRESENT/LATE signup or attendance ledger row)
  const presentUsersByEventId = new Map<string, Set<string>>();
  for (const evt of completedEventsDesc) {
    const present = new Set<string>();
    for (const s of signupsByEventId.get(evt.id) ?? []) {
      if (s.attendanceStatus === 'PRESENT' || s.attendanceStatus === 'LATE') {
        present.add(s.discordUserId);
      }
    }
    presentUsersByEventId.set(evt.id, present);
  }
  for (const row of ledgerRows) {
    if (row.eventId && ATTENDANCE_CATEGORIES.has(row.category)) {
      let set = presentUsersByEventId.get(row.eventId);
      if (!set) {
        set = new Set<string>();
        presentUsersByEventId.set(row.eventId, set);
      }
      set.add(row.discordUserId);
    }
  }

  // Overview KPIs
  const completedBc = completedEventsDesc.filter((e) => e.eventType.startsWith('BANG_CHIEN'));
  let bcWins = 0;
  let bcLosses = 0;
  let bcDraws = 0;
  for (const evt of completedBc) {
    if (evt.matchResult === 'WIN') bcWins += 1;
    else if (evt.matchResult === 'LOSS') bcLosses += 1;
    else if (evt.matchResult === 'DRAW') bcDraws += 1;
  }
  const decidedBc = bcWins + bcLosses + bcDraws;
  const bcWinRatePct = decidedBc > 0 ? round1((bcWins / decidedBc) * 100) : null;

  let totalWins = 0;
  let totalLosses = 0;
  let totalDraws = 0;
  for (const evt of completedEventsDesc) {
    if (evt.matchResult === 'WIN') totalWins += 1;
    else if (evt.matchResult === 'LOSS') totalLosses += 1;
    else if (evt.matchResult === 'DRAW') totalDraws += 1;
  }

  const fourWeekCutoffMs = exportedAt.getTime() - FOUR_WEEKS_MS;
  const recentBc = completedBc.filter(
    (evt) => toDate(evt.startAt).getTime() >= fourWeekCutoffMs,
  );
  let fourWeekBcAttendancePct: number | null = null;
  if (recentBc.length > 0 && profileRows.length > 0) {
    const totalPresentRecent = recentBc.reduce(
      (sum, evt) => sum + (presentUsersByEventId.get(evt.id)?.size ?? 0),
      0,
    );
    fourWeekBcAttendancePct = round1(
      Math.min(100, (totalPresentRecent / (recentBc.length * profileRows.length)) * 100),
    );
  }

  const profileCountByClassId = new Map<string, number>();
  let unassignedClassCount = 0;
  for (const profile of profileRows) {
    if (!profile.primaryClassId || !classById.has(profile.primaryClassId)) {
      unassignedClassCount += 1;
    } else {
      profileCountByClassId.set(
        profile.primaryClassId,
        (profileCountByClassId.get(profile.primaryClassId) ?? 0) + 1,
      );
    }
  }

  const totalProfiles = profileRows.length;
  const classBreakdown = classRows.map((cls) => {
    const count = profileCountByClassId.get(cls.id) ?? 0;
    return {
      code: cls.code,
      nameVi: cls.nameVi,
      roleGroup: cls.roleGroup,
      count,
      pct: totalProfiles > 0 ? round1((count / totalProfiles) * 100) : 0,
    };
  });
  if (unassignedClassCount > 0) {
    classBreakdown.push({
      code: 'unassigned',
      nameVi: 'Chưa chọn phái',
      roleGroup: 'FLEX',
      count: unassignedClassCount,
      pct: totalProfiles > 0 ? round1((unassignedClassCount / totalProfiles) * 100) : 0,
    });
  }

  const dormantMembers: ExportOverviewSummary['dormantMembers'] = [];
  if (completedEventsDesc.length >= 3) {
    for (const profile of profileRows) {
      let consecutiveMisses = 0;
      for (const evt of completedEventsDesc) {
        const present = presentUsersByEventId.get(evt.id);
        if (present?.has(profile.discordUserId)) {
          break;
        }
        consecutiveMisses += 1;
      }
      if (consecutiveMisses >= 3) {
        const cls = profile.primaryClassId ? classById.get(profile.primaryClassId) : undefined;
        dormantMembers.push({
          discordUserId: profile.discordUserId,
          ign: profile.ign,
          classNameVi: cls?.nameVi ?? null,
          combatPower: profile.combatPower,
          consecutiveMisses,
        });
      }
    }
    dormantMembers.sort(
      (a, b) => b.consecutiveMisses - a.consecutiveMisses || b.combatPower - a.combatPower,
    );
  }

  // Leaderboard (dual-metric balances for targetSeason)
  const balances = computeSeasonBalances(ledgerRows, targetSeason);
  const leaderboardUserIds = new Set<string>([
    ...balances.keys(),
    ...profileRows.map((p) => p.discordUserId),
  ]);

  const completedCount = completedEventsDesc.length;
  const leaderboardUnsorted: ExportLeaderboardEntry[] = [];
  for (const userId of leaderboardUserIds) {
    const profile = profileByUserId.get(userId);
    const bal = balances.get(userId);
    const cls = profile?.primaryClassId ? classById.get(profile.primaryClassId) : undefined;
    let attendedCompleted = 0;
    if (completedCount > 0) {
      for (const evt of completedEventsDesc) {
        if (presentUsersByEventId.get(evt.id)?.has(userId)) {
          attendedCompleted += 1;
        }
      }
    }

    leaderboardUnsorted.push({
      rank: 0,
      discordUserId: userId,
      ign: profile?.ign ?? null,
      primaryClassNameVi: cls?.nameVi ?? null,
      combatPower: profile?.combatPower ?? 0,
      bcCount: bal?.bcCount ?? 0,
      scrimCount: bal?.scrimCount ?? 0,
      benchCount: bal?.benchCount ?? 0,
      noShowCount: bal?.noShowCount ?? 0,
      earnedPoints: bal?.earnedPoints ?? 0,
      adjustmentPoints: bal?.adjustmentPoints ?? 0,
      redeemedPoints: bal?.redeemedPoints ?? 0,
      spendablePoints: bal?.spendablePoints ?? 0,
      attendanceRatePct:
        completedCount > 0 ? round1((attendedCompleted / completedCount) * 100) : null,
    });
  }

  leaderboardUnsorted.sort(
    (a, b) =>
      b.earnedPoints - a.earnedPoints ||
      b.spendablePoints - a.spendablePoints ||
      b.combatPower - a.combatPower ||
      a.discordUserId.localeCompare(b.discordUserId),
  );
  const leaderboard = leaderboardUnsorted.map((entry, idx) => ({
    ...entry,
    rank: idx + 1,
  }));

  // Event roster builder
  const buildEventSheetData = (event: EventRow, tabName: string): ExportEventSheetData => {
    const squads = [...(squadsByEventId.get(event.id) ?? [])].sort(
      (a, b) => a.squadIndex - b.squadIndex,
    );
    const assignments = [...(assignmentsByEventId.get(event.id) ?? [])].sort(
      (a, b) => a.slotIndex - b.slotIndex,
    );
    const signups = [...(signupsByEventId.get(event.id) ?? [])].sort(
      (a, b) => toDate(a.signedAt).getTime() - toDate(b.signedAt).getTime(),
    );

    const signupByUserId = new Map(signups.map((s) => [s.discordUserId, s]));
    const assignmentsBySquadId = new Map<string, SquadAssignmentRow[]>();
    const assignedUserIds = new Set<string>();

    for (const assignment of assignments) {
      assignedUserIds.add(assignment.discordUserId);
      const list = assignmentsBySquadId.get(assignment.squadId) ?? [];
      list.push(assignment);
      assignmentsBySquadId.set(assignment.squadId, list);
    }

    const rows: ExportEventRosterEntry[] = [];
    const buildEntryMeta = (userId: string) => {
      const signup = signupByUserId.get(userId);
      const profile = profileByUserId.get(userId);
      const classId = signup?.classId ?? profile?.primaryClassId ?? null;
      const cls = classId ? classById.get(classId) : undefined;
      const combatPower =
        signup && signup.combatPowerSnapshot > 0
          ? signup.combatPowerSnapshot
          : (profile?.combatPower ?? 0);
      return { signup, profile, cls, combatPower };
    };

    for (const sq of squads) {
      const sqAssignments = [...(assignmentsBySquadId.get(sq.id) ?? [])].sort(
        (a, b) => a.slotIndex - b.slotIndex,
      );
      for (const assignment of sqAssignments) {
        const { signup, profile, cls, combatPower } = buildEntryMeta(assignment.discordUserId);
        rows.push({
          squadIndex: sq.squadIndex,
          squadName: sq.name,
          laneRole: sq.laneRole,
          slotIndex: assignment.slotIndex,
          isLeader: assignment.isLeader,
          signupStatus: signup?.status ?? 'CONFIRMED',
          attendanceStatus: signup?.attendanceStatus ?? 'PENDING',
          discordUserId: assignment.discordUserId,
          ign: profile?.ign ?? null,
          classNameVi: cls?.nameVi ?? null,
          roleGroup: cls?.roleGroup ?? null,
          combatPower,
          note: signup?.note ?? null,
        });
      }
    }

    const unassignedSignups = signups
      .filter((s) => !assignedUserIds.has(s.discordUserId))
      .sort(
        (a, b) =>
          SIGNUP_STATUS_PRIORITY[a.status] - SIGNUP_STATUS_PRIORITY[b.status] ||
          toDate(a.signedAt).getTime() - toDate(b.signedAt).getTime(),
      );

    for (const signup of unassignedSignups) {
      const { profile, cls, combatPower } = buildEntryMeta(signup.discordUserId);
      rows.push({
        squadIndex: null,
        squadName: UNASSIGNED_GROUP_LABELS[signup.status],
        laneRole: null,
        slotIndex: null,
        isLeader: false,
        signupStatus: signup.status,
        attendanceStatus: signup.attendanceStatus,
        discordUserId: signup.discordUserId,
        ign: profile?.ign ?? null,
        classNameVi: cls?.nameVi ?? null,
        roleGroup: cls?.roleGroup ?? null,
        combatPower,
        note: signup.note,
      });
    }

    return {
      eventId: event.id,
      tabName,
      title: event.title,
      eventType: event.eventType,
      status: event.status,
      startAt: toDate(event.startAt),
      opponentName: event.opponentName,
      maxPlayers: event.maxPlayers,
      partySize: event.partySize,
      pinnedToMainSheet: event.pinnedToMainSheet,
      rows,
    };
  };

  const usedTabNames = new Set<string>();
  const eventTabs = activeAndRecentEvents.map((evt) =>
    buildEventSheetData(evt, deduplicateTabName(buildEventTabName(evt), usedTabNames)),
  );
  const tabByEventId = new Map(eventTabs.map((t) => [t.eventId, t]));

  const mainEvent = selectedMainEvent
    ? (tabByEventId.get(selectedMainEvent.id) ??
      buildEventSheetData(selectedMainEvent, buildEventTabName(selectedMainEvent)))
    : null;

  // Ledger audit log
  const explicitSeasonFilter = options?.seasonKey?.trim();
  const filteredLedger = (
    explicitSeasonFilter
      ? ledgerRows.filter((row) => row.seasonKey === targetSeason)
      : ledgerRows
  )
    .slice()
    .sort((a, b) => toDate(b.createdAt).getTime() - toDate(a.createdAt).getTime())
    .slice(0, 1000);

  const ledger: ExportLedgerEntry[] = filteredLedger.map((row) => ({
    createdAt: toDate(row.createdAt),
    seasonKey: row.seasonKey,
    eventId: row.eventId,
    eventTitle: row.eventId ? (eventById.get(row.eventId)?.title ?? null) : null,
    discordUserId: row.discordUserId,
    ign: profileByUserId.get(row.discordUserId)?.ign ?? null,
    category: row.category,
    deltaPoints: row.deltaPoints,
    reason: row.reason,
    grantedBy: row.grantedBy,
    grantedByIgn: profileByUserId.get(row.grantedBy)?.ign ?? null,
  }));

  return {
    guildId: guild.guildId,
    guildName: guild.name,
    seasonKey: targetSeason,
    exportedAt,
    overview: {
      totalProfiles,
      activeProfilesCount: leaderboardUserIds.size,
      fourWeekBcAttendancePct,
      completedBcCount: completedBc.length,
      bcWins,
      bcLosses,
      bcDraws,
      bcWinRatePct,
      totalCompletedEvents: completedEventsDesc.length,
      totalWins,
      totalLosses,
      totalDraws,
      classBreakdown,
      dormantMembers,
    },
    leaderboard,
    mainEvent,
    eventTabs,
    ledger,
  };
}

/**
 * Build rows (including Row 1 header) for `Tong_Quan_Bang`.
 */
export function buildOverviewSheetRows(snapshot: GuildExportSnapshot): SheetRowValues[] {
  const { overview, mainEvent } = snapshot;
  const mainEventValue = mainEvent
    ? mainEvent.title
    : 'Chưa có sự kiện đang mở';
  const mainEventDetail = mainEvent
    ? `${mainEvent.eventType} • ${formatVietnamDateTime(mainEvent.startAt)} (UTC+7) • ${mainEvent.rows.length} đăng ký`
    : 'Tạo trận bằng /event create';

  const rows: SheetRowValues[] = [
    ['Hạng mục', 'Chỉ số / Thành phần', 'Giá trị / Số lượng', 'Chi tiết / Ghi chú'],
    [
      'Tổng quan Bang hội',
      'Tên Bang hội',
      snapshot.guildName,
      `Guild ID: ${snapshot.guildId} • Mùa giải: ${snapshot.seasonKey}`,
    ],
    ['Tổng quan Bang hội', 'Trận chính (Doi_Hinh_Chinh)', mainEventValue, mainEventDetail],
    [
      'Tổng quan Bang hội',
      'Quân số hồ sơ (Active Profiles)',
      overview.totalProfiles,
      `Thành viên phát sinh dữ liệu: ${overview.activeProfilesCount} • Cập nhật: ${formatVietnamDateTime(snapshot.exportedAt)}`,
    ],
    [
      'Tổng quan Bang hội',
      'Tỷ lệ đi Bang Chiến (4 tuần)',
      formatPctLabel(overview.fourWeekBcAttendancePct),
      `${overview.completedBcCount} trận Bang Chiến đã hoàn tất`,
    ],
    [
      'Tổng quan Bang hội',
      'Thành tích Bang Chiến (Thắng/Thua/Hòa)',
      `${overview.bcWins}/${overview.bcLosses}/${overview.bcDraws}`,
      `Tỷ lệ thắng: ${formatPctLabel(overview.bcWinRatePct)}`,
    ],
    [
      'Tổng quan Bang hội',
      'Tổng số trận hoàn tất (Mọi loại)',
      overview.totalCompletedEvents,
      `Thắng: ${overview.totalWins} • Thua: ${overview.totalLosses} • Hòa: ${overview.totalDraws}`,
    ],
  ];

  for (const cls of overview.classBreakdown) {
    rows.push([
      'Cơ cấu Lưu phái',
      `${cls.nameVi} (${cls.code})`,
      cls.count,
      `${cls.roleGroup} • ${cls.pct.toFixed(1)}%`,
    ]);
  }

  if (overview.dormantMembers.length === 0) {
    rows.push([
      'Vắng >= 3 trận liên tiếp',
      'Không có thành viên vắng >= 3 trận liên tiếp',
      0,
      'Chuyên cần ổn định',
    ]);
  } else {
    for (const dormant of overview.dormantMembers) {
      rows.push([
        'Vắng >= 3 trận liên tiếp',
        dormant.ign?.trim() || dormant.discordUserId,
        dormant.consecutiveMisses,
        `Discord: ${dormant.discordUserId} • Phái: ${dormant.classNameVi ?? 'Chưa rõ'} • CL: ${dormant.combatPower}`,
      ]);
    }
  }

  return rows;
}

/**
 * Build rows (including Row 1 header) for `Bang_Tich_Diem`.
 */
export function buildLeaderboardSheetRows(snapshot: GuildExportSnapshot): SheetRowValues[] {
  const rows: SheetRowValues[] = [
    [
      'STT',
      'IGN',
      'Discord ID',
      'Lưu phái chính',
      'Công lực',
      'Số trận BC',
      'Số trận Scrim',
      'Số lần No-Show',
      'Điểm chuyên cần',
      'Thưởng/Phạt',
      'Đã đổi quà',
      'Số dư khả dụng',
      'Tỷ lệ đi %',
    ],
  ];

  for (const row of snapshot.leaderboard) {
    rows.push([
      row.rank,
      row.ign?.trim() || 'Chưa đặt IGN',
      row.discordUserId,
      row.primaryClassNameVi ?? 'Chưa chọn',
      row.combatPower,
      row.bcCount,
      row.scrimCount,
      row.noShowCount,
      row.earnedPoints,
      row.adjustmentPoints,
      row.redeemedPoints,
      row.spendablePoints,
      formatPctLabel(row.attendanceRatePct),
    ]);
  }

  return rows;
}

/**
 * Build rows (including Row 1 header) for `Doi_Hinh_Chinh` or a per-event `Tran_DD-MM_<shortId>` tab.
 */
export function buildEventRosterSheetRows(
  eventData: ExportEventSheetData | null,
): SheetRowValues[] {
  const rows: SheetRowValues[] = [
    [
      'Sự kiện',
      'Thời gian (UTC+7)',
      'Tổ đội',
      'Tuyến',
      'Vị trí',
      'Vai trò',
      'Trạng thái ĐK',
      'Chấm công',
      'IGN',
      'Discord ID',
      'Lưu phái',
      'Nhóm phái',
      'Công lực',
      'Ghi chú',
    ],
  ];

  if (!eventData) {
    rows.push([
      'Chưa có sự kiện đang mở',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      0,
      'Dùng /event create để tạo lịch mới',
    ]);
    return rows;
  }

  const startAtText = formatVietnamDateTime(eventData.startAt);
  if (eventData.rows.length === 0) {
    rows.push([
      eventData.title,
      startAtText,
      'Chưa có đăng ký',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      0,
      eventData.opponentName ? `Đối thủ: ${eventData.opponentName}` : '',
    ]);
    return rows;
  }

  for (const entry of eventData.rows) {
    rows.push([
      eventData.title,
      startAtText,
      entry.squadName,
      entry.laneRole ?? '—',
      entry.slotIndex !== null ? entry.slotIndex : '—',
      entry.isLeader ? 'Đội trưởng' : 'Thành viên',
      entry.signupStatus,
      entry.attendanceStatus,
      entry.ign?.trim() || 'Chưa đặt IGN',
      entry.discordUserId,
      entry.classNameVi ?? 'Chưa chọn',
      entry.roleGroup ?? 'FLEX',
      entry.combatPower,
      entry.note ?? '',
    ]);
  }

  return rows;
}

/**
 * Build rows (including Row 1 header) for `Lich_Su_Giao_Dich`.
 */
export function buildLedgerSheetRows(snapshot: GuildExportSnapshot): SheetRowValues[] {
  const rows: SheetRowValues[] = [
    [
      'Thời gian',
      'Mùa',
      'Trận',
      'IGN',
      'Discord ID',
      'Loại',
      'Điểm +/-',
      'Lý do',
      'Người chấm',
    ],
  ];

  for (const entry of snapshot.ledger) {
    rows.push([
      formatVietnamDateTime(entry.createdAt, true),
      entry.seasonKey,
      entry.eventTitle ?? (entry.eventId ? entry.eventId.slice(0, 8) : 'Thủ công'),
      entry.ign?.trim() || 'Chưa đặt IGN',
      entry.discordUserId,
      entry.category,
      entry.deltaPoints,
      entry.reason ?? '',
      entry.grantedByIgn?.trim() || entry.grantedBy,
    ]);
  }

  return rows;
}

function populateStyledWorksheet(
  workbook: ExcelJS.Workbook,
  sheetName: string,
  rows: readonly SheetRowValues[],
): void {
  const worksheet = workbook.addWorksheet(sheetName);
  worksheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const rowValues of rows) {
    worksheet.addRow([...rowValues]);
  }

  const headerRow = worksheet.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFBE185D' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  for (let rowIdx = 2; rowIdx <= rows.length; rowIdx++) {
    const dataRow = worksheet.getRow(rowIdx);
    dataRow.height = 20;
    if (rowIdx % 2 === 0) {
      dataRow.eachCell({ includeEmpty: true }, (cell) => {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFDF2F8' },
        };
      });
    }
  }

  const colCount = rows[0]?.length ?? 1;
  for (let colIdx = 1; colIdx <= colCount; colIdx++) {
    let maxLen = 8;
    for (const row of rows) {
      const val = row[colIdx - 1];
      if (val !== undefined && val !== null) {
        const len = String(val).length;
        if (len > maxLen) {
          maxLen = len;
        }
      }
    }
    worksheet.getColumn(colIdx).width = Math.min(50, Math.max(12, maxLen + 4));
  }
}

/**
 * Generate a 4-sheet styled `.xlsx` workbook buffer strictly in RAM (no disk temp files).
 */
export async function buildGuildWorkbookBuffer(
  snapshot: GuildExportSnapshot,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Bổng Ngoo (NTH Guild Bot)';
  workbook.created = toDate(snapshot.exportedAt);

  populateStyledWorksheet(workbook, 'Tong_Quan_Bang', buildOverviewSheetRows(snapshot));
  populateStyledWorksheet(workbook, 'Bang_Tich_Diem', buildLeaderboardSheetRows(snapshot));
  populateStyledWorksheet(
    workbook,
    'Doi_Hinh_Chinh',
    buildEventRosterSheetRows(snapshot.mainEvent),
  );
  populateStyledWorksheet(workbook, 'Lich_Su_Giao_Dich', buildLedgerSheetRows(snapshot));

  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
}
