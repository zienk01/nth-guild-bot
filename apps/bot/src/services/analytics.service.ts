import { asc, eq } from 'drizzle-orm';
import {
  eventSignups,
  eventSquads,
  events,
  gameClasses,
  guildPointLedger,
  guilds,
  memberProfiles,
  squadAssignments,
  type AppDatabase,
  type EventRow,
  type EventSignupRow,
  type GameClassRow,
  type GuildRow,
} from '@nth/db';
import {
  computeSeasonBalances,
  type EventType,
  type LedgerCategory,
  type MatchResult,
  type RoleGroup,
} from '@nth/shared';
import { getSeasonLeaderboard } from './points.service.js';
import { resolveMainSheetEvent } from './sheets-sync.service.js';

const ATTENDANCE_CATEGORIES = new Set<LedgerCategory>(['BANG_CHIEN', 'SCRIM', 'BENCH']);
const DORMANT_THRESHOLD_CONSECUTIVE_MISSES = 3;
const RECENT_ATTENDANCE_WINDOW = 4;

export type ShortageRoleWarning = 'HEALER' | 'TANK';

export interface HealthCompletedEventInput {
  id: string;
  matchResult: MatchResult | 'PENDING';
  presentUserIds: ReadonlySet<string>;
  startAt?: Date | string;
  eventType?: EventType;
}

export interface HealthMemberInput {
  userId: string;
  ign?: string | null;
  roleGroup: RoleGroup | null;
  classCode?: string | null;
  className: string | null;
  emojiMarkup?: string | null;
  combatPower?: number;
}

export interface GuildHealthInput {
  completedEvents: readonly HealthCompletedEventInput[];
  members: readonly HealthMemberInput[];
}

export interface ClassDistributionEntry {
  classCode: string | null;
  className: string;
  emojiMarkup: string;
  roleGroup: RoleGroup | null;
  count: number;
  pct: number;
}

export interface GuildHealthSummary {
  totalActiveMembers: number;
  recentAttendanceRatePct: number;
  winCount: number;
  lossCount: number;
  drawCount: number;
  winRatePct: number;
  classDistribution: ClassDistributionEntry[];
  dormantUserIds: string[];
  shortageWarnings: ShortageRoleWarning[];
}

export interface MemberPersonalStatsReport {
  guildName: string;
  seasonKey: string;
  discordUserId: string;
  ign: string | null;
  combatPower: number;
  primaryClass: {
    nameVi: string;
    emojiMarkup: string;
    colorHex: string;
    logoUrl: string | null;
  } | null;
  earnedPoints: number;
  spendablePoints: number;
  rank: number | null;
  totalRanked: number;
  bcCount: number;
  scrimCount: number;
  benchCount: number;
  noShowCount: number;
}

export interface LeaderSquadPowerStat {
  squadIndex: number;
  name: string;
  laneRole: string | null;
  memberCount: number;
  maxSlots: number;
  totalCombatPower: number;
  avgCombatPower: number;
}

export interface LeaderOpponentMatchSummary {
  eventId: string;
  title: string;
  opponentName: string | null;
  matchResult: MatchResult | 'PENDING';
  startAt: Date;
}

export interface LeaderEventStatsReport {
  guildName: string;
  event: EventRow | null;
  confirmedCount: number;
  benchCount: number;
  tentativeCount: number;
  absentCount: number;
  healerCount: number;
  tankCount: number;
  unknownClassCount: number;
  targetSquadCount: number;
  missingHealers: number;
  missingTanks: number;
  overallAvgCombatPower: number;
  squadPowerStats: LeaderSquadPowerStat[];
  pendingNoShows: Array<{ discordUserId: string; ign: string | null }>;
  confirmedNoShowCount: number;
  headToHead: {
    opponentName: string;
    wins: number;
    losses: number;
    draws: number;
  } | null;
  recentMatches: LeaderOpponentMatchSummary[];
}

export interface OverviewRecentEventTrend {
  eventId: string;
  title: string;
  startAt: Date;
  presentCount: number;
  attendancePct: number;
}

export interface OverviewSeasonLeaderEntry {
  rank: number;
  discordUserId: string;
  ign: string | null;
  emojiMarkup: string;
  earnedPoints: number;
  spendablePoints: number;
  bcCount: number;
  scrimCount: number;
}

export interface OverviewDormantMemberEntry {
  discordUserId: string;
  ign: string | null;
  className: string | null;
  emojiMarkup: string;
  combatPower: number;
  consecutiveMisses: number;
}

export interface GuildOverviewReport {
  guildName: string;
  seasonKey: string;
  googleSheetUrl: string | null;
  sheetSyncEnabled: boolean;
  summary: GuildHealthSummary;
  recentTrends: OverviewRecentEventTrend[];
  sectDistribution: ClassDistributionEntry[];
  topLeaders: OverviewSeasonLeaderEntry[];
  dormantMembers: OverviewDormantMemberEntry[];
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

async function fetchGuildOrThrow(db: AppDatabase, guildId: string): Promise<GuildRow> {
  const query = db.select().from(guilds).where(eq(guilds.guildId, guildId));
  const rows =
    typeof (query as { limit?: unknown }).limit === 'function'
      ? await query.limit(1)
      : await query;
  const guild = rows[0];
  if (!guild) {
    throw new Error('Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước nhé!');
  }
  return guild;
}

async function fetchOrderedClasses(db: AppDatabase, guildId: string): Promise<GameClassRow[]> {
  const query = db.select().from(gameClasses).where(eq(gameClasses.guildId, guildId));
  const rows =
    typeof (query as { orderBy?: unknown }).orderBy === 'function'
      ? await query.orderBy(asc(gameClasses.sortOrder), asc(gameClasses.nameVi))
      : await query;
  return [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.nameVi.localeCompare(b.nameVi));
}

function resolveRequestedEvent(allEvents: readonly EventRow[], rawQuery: string): EventRow {
  const query = rawQuery.trim().toLowerCase();
  const matched =
    allEvents.find((evt) => evt.id.toLowerCase() === query) ??
    allEvents.find((evt) => evt.id.toLowerCase().startsWith(query)) ??
    allEvents.find((evt) => evt.title.trim().toLowerCase() === query) ??
    allEvents.find((evt) => evt.title.toLowerCase().includes(query));
  if (!matched) {
    throw new Error(`Không tìm thấy sự kiện khớp với \`${rawQuery}\`.`);
  }
  return matched;
}

/**
 * Render a fixed-width Unicode block progress bar (`█` / `░`) for Discord Embeds.
 */
export function renderProgressBar(count: number, total: number, width = 10): string {
  const resolvedWidth = Math.max(0, Math.floor(width));
  if (resolvedWidth === 0) {
    return '';
  }
  if (!Number.isFinite(count) || !Number.isFinite(total) || total <= 0 || count <= 0) {
    return '░'.repeat(resolvedWidth);
  }
  const ratio = Math.max(0, Math.min(1, count / total));
  const filled = Math.round(ratio * resolvedWidth);
  return `${'█'.repeat(filled)}${'░'.repeat(resolvedWidth - filled)}`;
}

/**
 * Compute guild-wide health analytics: attendance trend, W/L/D record, class distribution,
 * dormant members (absent >= 3 consecutive completed events), and HEALER/TANK shortages.
 */
export function computeGuildHealthSummary(input: GuildHealthInput): GuildHealthSummary {
  const hasStartAt = input.completedEvents.some((evt) => evt.startAt !== undefined);
  const orderedEvents = hasStartAt
    ? [...input.completedEvents].sort(
        (a, b) =>
          (a.startAt ? toDate(a.startAt).getTime() : 0) -
          (b.startAt ? toDate(b.startAt).getTime() : 0),
      )
    : [...input.completedEvents];

  const totalActiveMembers = input.members.length;
  const recentEvents = orderedEvents.slice(-RECENT_ATTENDANCE_WINDOW);

  let recentAttendanceRatePct = 0;
  if (recentEvents.length > 0 && totalActiveMembers > 0) {
    const totalPresent = recentEvents.reduce(
      (sum, evt) => sum + evt.presentUserIds.size,
      0,
    );
    recentAttendanceRatePct = round1(
      Math.min(100, (totalPresent / (recentEvents.length * totalActiveMembers)) * 100),
    );
  }

  let winCount = 0;
  let lossCount = 0;
  let drawCount = 0;
  for (const evt of orderedEvents) {
    if (evt.matchResult === 'WIN') winCount += 1;
    else if (evt.matchResult === 'LOSS') lossCount += 1;
    else if (evt.matchResult === 'DRAW') drawCount += 1;
  }
  const decidedMatches = winCount + lossCount + drawCount;
  const winRatePct = decidedMatches > 0 ? round1((winCount / decidedMatches) * 100) : 0;

  const distributionBuckets = new Map<
    string,
    {
      classCode: string | null;
      className: string;
      emojiMarkup: string;
      roleGroup: RoleGroup | null;
      count: number;
    }
  >();

  let healerCount = 0;
  let tankCount = 0;

  for (const member of input.members) {
    if (member.roleGroup === 'HEALER') healerCount += 1;
    if (member.roleGroup === 'TANK') tankCount += 1;

    const className = member.className?.trim() || 'Chưa chọn phái';
    const classCode = member.classCode?.trim() || null;
    const key = classCode ?? className;
    const existing = distributionBuckets.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      distributionBuckets.set(key, {
        classCode,
        className,
        emojiMarkup: member.emojiMarkup?.trim() || '❔',
        roleGroup: member.roleGroup ?? null,
        count: 1,
      });
    }
  }

  const classDistribution: ClassDistributionEntry[] = [...distributionBuckets.values()]
    .map((bucket) => ({
      ...bucket,
      pct: totalActiveMembers > 0 ? round1((bucket.count / totalActiveMembers) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count || a.className.localeCompare(b.className));

  const dormantUserIds: string[] = [];
  if (orderedEvents.length >= DORMANT_THRESHOLD_CONSECUTIVE_MISSES) {
    for (const member of input.members) {
      let consecutiveMisses = 0;
      for (let i = orderedEvents.length - 1; i >= 0; i--) {
        if (orderedEvents[i]!.presentUserIds.has(member.userId)) {
          break;
        }
        consecutiveMisses += 1;
      }
      if (consecutiveMisses >= DORMANT_THRESHOLD_CONSECUTIVE_MISSES) {
        dormantUserIds.push(member.userId);
      }
    }
  }

  const shortageWarnings: ShortageRoleWarning[] = [];
  if (healerCount === 0 || healerCount * 100 < totalActiveMembers * 12) {
    shortageWarnings.push('HEALER');
  }
  if (tankCount === 0 || tankCount * 10 < totalActiveMembers) {
    shortageWarnings.push('TANK');
  }

  return {
    totalActiveMembers,
    recentAttendanceRatePct,
    winCount,
    lossCount,
    drawCount,
    winRatePct,
    classDistribution,
    dormantUserIds,
    shortageWarnings,
  };
}

/**
 * Load a member's personal season points, rank, class logo, and attendance breakdown for `/stats me`.
 */
export async function loadMemberPersonalStats(
  db: AppDatabase,
  guildId: string,
  userId: string,
): Promise<MemberPersonalStatsReport> {
  const guild = await fetchGuildOrThrow(db, guildId);
  const [profileRows, classRows, leaderboard] = await Promise.all([
    db.select().from(memberProfiles).where(eq(memberProfiles.guildId, guildId)),
    fetchOrderedClasses(db, guildId),
    getSeasonLeaderboard(db, guildId, guild.activeSeasonKey),
  ]);

  const profile = profileRows.find((p) => p.discordUserId === userId) ?? null;
  const classById = new Map(classRows.map((c) => [c.id, c]));
  const primaryClassRow = profile?.primaryClassId
    ? classById.get(profile.primaryClassId)
    : undefined;

  const rankIndex = leaderboard.findIndex((row) => row.discordUserId === userId);
  const entry = rankIndex >= 0 ? leaderboard[rankIndex]! : null;

  return {
    guildName: guild.name,
    seasonKey: guild.activeSeasonKey,
    discordUserId: userId,
    ign: profile?.ign ?? null,
    combatPower: profile?.combatPower ?? 0,
    primaryClass: primaryClassRow
      ? {
          nameVi: primaryClassRow.nameVi,
          emojiMarkup: primaryClassRow.emojiMarkup,
          colorHex: primaryClassRow.colorHex,
          logoUrl: primaryClassRow.logoUrl,
        }
      : null,
    earnedPoints: entry?.earnedPoints ?? 0,
    spendablePoints: entry?.spendablePoints ?? 0,
    rank: rankIndex >= 0 ? rankIndex + 1 : null,
    totalRanked: leaderboard.length,
    bcCount: entry?.bcCount ?? 0,
    scrimCount: entry?.scrimCount ?? 0,
    benchCount: entry?.benchCount ?? 0,
    noShowCount: entry?.noShowCount ?? 0,
  };
}

/**
 * Load tactical leader analytics for `/stats leader [event_id]`.
 */
export async function loadLeaderEventStats(
  db: AppDatabase,
  guildId: string,
  rawEventQuery?: string | null,
): Promise<LeaderEventStatsReport> {
  const guild = await fetchGuildOrThrow(db, guildId);
  const [rawEvents, classRows, profileRows] = await Promise.all([
    db.select().from(events).where(eq(events.guildId, guildId)),
    fetchOrderedClasses(db, guildId),
    db.select().from(memberProfiles).where(eq(memberProfiles.guildId, guildId)),
  ]);

  const eventRows = [...rawEvents].sort(
    (a, b) => toDate(a.startAt).getTime() - toDate(b.startAt).getTime(),
  );
  const nonCancelled = eventRows.filter((e) => e.status !== 'CANCELLED');
  const openEvents = nonCancelled.filter((e) => e.status === 'OPEN' || e.status === 'LOCKED');
  const completedDesc = nonCancelled
    .filter((e) => e.status === 'COMPLETED')
    .sort((a, b) => toDate(b.startAt).getTime() - toDate(a.startAt).getTime());

  let targetEvent: EventRow | null = null;
  if (rawEventQuery?.trim()) {
    targetEvent = resolveRequestedEvent(nonCancelled, rawEventQuery);
  } else {
    targetEvent = resolveMainSheetEvent(openEvents) ?? openEvents[0] ?? completedDesc[0] ?? null;
  }

  const recentMatches: LeaderOpponentMatchSummary[] = completedDesc
    .filter((evt) => evt.matchResult !== 'PENDING')
    .slice(0, 8)
    .map((evt) => ({
      eventId: evt.id,
      title: evt.title,
      opponentName: evt.opponentName,
      matchResult: evt.matchResult,
      startAt: toDate(evt.startAt),
    }));

  const targetOpponent = targetEvent?.opponentName?.trim() || null;
  let headToHead: LeaderEventStatsReport['headToHead'] = null;
  if (targetOpponent) {
    const normalizedOpp = targetOpponent.toLowerCase();
    const vsMatches = completedDesc.filter(
      (evt) =>
        evt.opponentName?.trim().toLowerCase() === normalizedOpp && evt.matchResult !== 'PENDING',
    );
    headToHead = {
      opponentName: targetOpponent,
      wins: vsMatches.filter((m) => m.matchResult === 'WIN').length,
      losses: vsMatches.filter((m) => m.matchResult === 'LOSS').length,
      draws: vsMatches.filter((m) => m.matchResult === 'DRAW').length,
    };
  }

  if (!targetEvent) {
    return {
      guildName: guild.name,
      event: null,
      confirmedCount: 0,
      benchCount: 0,
      tentativeCount: 0,
      absentCount: 0,
      healerCount: 0,
      tankCount: 0,
      unknownClassCount: 0,
      targetSquadCount: 0,
      missingHealers: 0,
      missingTanks: 0,
      overallAvgCombatPower: 0,
      squadPowerStats: [],
      pendingNoShows: [],
      confirmedNoShowCount: 0,
      headToHead,
      recentMatches,
    };
  }

  const [signupRows, squadRows, assignmentRows, eventLedgerRows] = await Promise.all([
    db.select().from(eventSignups).where(eq(eventSignups.eventId, targetEvent.id)),
    db.select().from(eventSquads).where(eq(eventSquads.eventId, targetEvent.id)),
    db.select().from(squadAssignments).where(eq(squadAssignments.eventId, targetEvent.id)),
    db.select().from(guildPointLedger).where(eq(guildPointLedger.eventId, targetEvent.id)),
  ]);

  const classById = new Map(classRows.map((c) => [c.id, c]));
  const profileByUserId = new Map(profileRows.map((p) => [p.discordUserId, p]));

  const confirmed = signupRows.filter((s) => s.status === 'CONFIRMED');
  const benchCount = signupRows.filter((s) => s.status === 'BENCH').length;
  const tentativeCount = signupRows.filter((s) => s.status === 'TENTATIVE').length;
  const absentCount = signupRows.filter((s) => s.status === 'ABSENT').length;

  let healerCount = 0;
  let tankCount = 0;
  let unknownClassCount = 0;
  let totalConfirmedCp = 0;
  const cpByUserId = new Map<string, number>();

  for (const signup of confirmed) {
    const profile = profileByUserId.get(signup.discordUserId);
    const resolvedClassId = signup.classId ?? profile?.primaryClassId ?? null;
    const cls = resolvedClassId ? classById.get(resolvedClassId) : undefined;
    if (!cls) {
      unknownClassCount += 1;
    } else if (cls.roleGroup === 'HEALER') {
      healerCount += 1;
    } else if (cls.roleGroup === 'TANK') {
      tankCount += 1;
    }

    const cp =
      signup.combatPowerSnapshot > 0 ? signup.combatPowerSnapshot : (profile?.combatPower ?? 0);
    totalConfirmedCp += cp;
    cpByUserId.set(signup.discordUserId, cp);
  }

  const orderedSquads = [...squadRows].sort((a, b) => a.squadIndex - b.squadIndex);
  const targetSquadCount =
    orderedSquads.length > 0
      ? orderedSquads.length
      : Math.max(1, Math.ceil(targetEvent.maxPlayers / Math.max(1, targetEvent.partySize)));
  const missingHealers = Math.max(0, targetSquadCount - healerCount);
  const missingTanks = Math.max(0, targetSquadCount - tankCount);
  const overallAvgCombatPower =
    confirmed.length > 0 ? Math.round(totalConfirmedCp / confirmed.length) : 0;

  const assignmentsBySquadId = new Map<string, typeof assignmentRows>();
  for (const assignment of assignmentRows) {
    const list = assignmentsBySquadId.get(assignment.squadId) ?? [];
    list.push(assignment);
    assignmentsBySquadId.set(assignment.squadId, list);
  }

  const squadPowerStats: LeaderSquadPowerStat[] = orderedSquads.map((sq) => {
    const members = assignmentsBySquadId.get(sq.id) ?? [];
    let totalPower = 0;
    for (const member of members) {
      const cp =
        cpByUserId.get(member.discordUserId) ??
        profileByUserId.get(member.discordUserId)?.combatPower ??
        0;
      totalPower += Math.max(0, cp);
    }
    return {
      squadIndex: sq.squadIndex,
      name: sq.name,
      laneRole: sq.laneRole,
      memberCount: members.length,
      maxSlots: sq.maxSlots,
      totalCombatPower: totalPower,
      avgCombatPower: members.length > 0 ? Math.round(totalPower / members.length) : 0,
    };
  });

  const ledgerSettledUsers = new Set<string>();
  for (const entry of eventLedgerRows) {
    if (ATTENDANCE_CATEGORIES.has(entry.category) || entry.category === 'NO_SHOW') {
      ledgerSettledUsers.add(entry.discordUserId);
    }
  }

  const pendingNoShows = confirmed
    .filter(
      (s) =>
        s.attendanceStatus === 'PENDING' && !ledgerSettledUsers.has(s.discordUserId),
    )
    .map((s) => ({
      discordUserId: s.discordUserId,
      ign: profileByUserId.get(s.discordUserId)?.ign ?? null,
    }));

  const confirmedNoShowCount = signupRows.filter((s) => s.attendanceStatus === 'NO_SHOW').length;

  return {
    guildName: guild.name,
    event: targetEvent,
    confirmedCount: confirmed.length,
    benchCount,
    tentativeCount,
    absentCount,
    healerCount,
    tankCount,
    unknownClassCount,
    targetSquadCount,
    missingHealers,
    missingTanks,
    overallAvgCombatPower,
    squadPowerStats,
    pendingNoShows,
    confirmedNoShowCount,
    headToHead,
    recentMatches,
  };
}

/**
 * Load the Guild Master executive overview report for `/overview`.
 */
export async function loadGuildOverviewReport(
  db: AppDatabase,
  guildId: string,
): Promise<GuildOverviewReport> {
  const guild = await fetchGuildOrThrow(db, guildId);
  const [classRows, profileRows, rawEvents, ledgerRows] = await Promise.all([
    fetchOrderedClasses(db, guildId),
    db.select().from(memberProfiles).where(eq(memberProfiles.guildId, guildId)),
    db.select().from(events).where(eq(events.guildId, guildId)),
    db.select().from(guildPointLedger).where(eq(guildPointLedger.guildId, guildId)),
  ]);

  const completedEventsAsc = rawEvents
    .filter((evt) => evt.status === 'COMPLETED')
    .sort((a, b) => toDate(a.startAt).getTime() - toDate(b.startAt).getTime());

  const recentCompletedForCheck = completedEventsAsc.slice(-30);
  const signupsByEventId = new Map<string, EventSignupRow[]>();
  await Promise.all(
    recentCompletedForCheck.map(async (evt) => {
      const rows = await db
        .select()
        .from(eventSignups)
        .where(eq(eventSignups.eventId, evt.id));
      signupsByEventId.set(evt.id, rows);
    }),
  );

  const presentUsersByEventId = new Map<string, Set<string>>();
  for (const evt of completedEventsAsc) {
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

  const classById = new Map(classRows.map((c) => [c.id, c]));
  const profileByUserId = new Map(profileRows.map((p) => [p.discordUserId, p]));

  const members: HealthMemberInput[] = profileRows.map((p) => {
    const cls = p.primaryClassId ? classById.get(p.primaryClassId) : undefined;
    return {
      userId: p.discordUserId,
      ign: p.ign,
      roleGroup: cls?.roleGroup ?? null,
      classCode: cls?.code ?? null,
      className: cls?.nameVi ?? null,
      emojiMarkup: cls?.emojiMarkup ?? '❔',
      combatPower: p.combatPower,
    };
  });

  const healthCompletedEvents: HealthCompletedEventInput[] = completedEventsAsc.map((evt) => ({
    id: evt.id,
    matchResult: evt.matchResult,
    presentUserIds: presentUsersByEventId.get(evt.id) ?? new Set<string>(),
    startAt: toDate(evt.startAt),
    eventType: evt.eventType,
  }));

  const summary = computeGuildHealthSummary({
    completedEvents: healthCompletedEvents,
    members,
  });

  const totalMembers = summary.totalActiveMembers;
  const recentTrends: OverviewRecentEventTrend[] = completedEventsAsc
    .slice(-RECENT_ATTENDANCE_WINDOW)
    .map((evt) => {
      const presentCount = presentUsersByEventId.get(evt.id)?.size ?? 0;
      const attendancePct =
        totalMembers > 0 ? round1(Math.min(100, (presentCount / totalMembers) * 100)) : 0;
      return {
        eventId: evt.id,
        title: evt.title,
        startAt: toDate(evt.startAt),
        presentCount,
        attendancePct,
      };
    });

  // Merge active guild classes so all 10 sects appear even with 0 members
  const countByClassCode = new Map<string, ClassDistributionEntry>();
  for (const dist of summary.classDistribution) {
    if (dist.classCode) {
      countByClassCode.set(dist.classCode, dist);
    }
  }
  const sectDistribution: ClassDistributionEntry[] = classRows
    .filter((c) => c.isActive)
    .map((cls) => {
      const existing = countByClassCode.get(cls.code);
      return {
        classCode: cls.code,
        className: cls.nameVi,
        emojiMarkup: cls.emojiMarkup,
        roleGroup: cls.roleGroup,
        count: existing?.count ?? 0,
        pct: existing?.pct ?? 0,
      };
    });
  for (const dist of summary.classDistribution) {
    if (!dist.classCode) {
      sectDistribution.push(dist);
    }
  }
  sectDistribution.sort((a, b) => b.count - a.count || a.className.localeCompare(b.className));

  const seasonBalances = computeSeasonBalances(ledgerRows, guild.activeSeasonKey);
  const topLeaders: OverviewSeasonLeaderEntry[] = [...seasonBalances.values()]
    .sort(
      (a, b) =>
        b.earnedPoints - a.earnedPoints ||
        b.spendablePoints - a.spendablePoints ||
        a.discordUserId.localeCompare(b.discordUserId),
    )
    .slice(0, 10)
    .map((bal, idx) => {
      const profile = profileByUserId.get(bal.discordUserId);
      const cls = profile?.primaryClassId ? classById.get(profile.primaryClassId) : undefined;
      return {
        rank: idx + 1,
        discordUserId: bal.discordUserId,
        ign: profile?.ign ?? null,
        emojiMarkup: cls?.emojiMarkup ?? '❔',
        earnedPoints: bal.earnedPoints,
        spendablePoints: bal.spendablePoints,
        bcCount: bal.bcCount,
        scrimCount: bal.scrimCount,
      };
    });

  const dormantMembers: OverviewDormantMemberEntry[] = summary.dormantUserIds
    .map((userId) => {
      const profile = profileByUserId.get(userId);
      const cls = profile?.primaryClassId ? classById.get(profile.primaryClassId) : undefined;
      let consecutiveMisses = 0;
      for (let i = completedEventsAsc.length - 1; i >= 0; i--) {
        if (presentUsersByEventId.get(completedEventsAsc[i]!.id)?.has(userId)) {
          break;
        }
        consecutiveMisses += 1;
      }
      return {
        discordUserId: userId,
        ign: profile?.ign ?? null,
        className: cls?.nameVi ?? null,
        emojiMarkup: cls?.emojiMarkup ?? '❔',
        combatPower: profile?.combatPower ?? 0,
        consecutiveMisses,
      };
    })
    .sort((a, b) => b.consecutiveMisses - a.consecutiveMisses || b.combatPower - a.combatPower);

  const googleSheetUrl = guild.googleSheetId
    ? `https://docs.google.com/spreadsheets/d/${guild.googleSheetId}/edit`
    : null;

  return {
    guildName: guild.name,
    seasonKey: guild.activeSeasonKey,
    googleSheetUrl,
    sheetSyncEnabled: guild.sheetSyncEnabled,
    summary,
    recentTrends,
    sectDistribution,
    topLeaders,
    dormantMembers,
  };
}
