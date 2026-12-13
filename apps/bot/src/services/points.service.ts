import { and, desc, eq } from 'drizzle-orm';
import { ChannelType } from 'discord.js';
import {
  DEFAULT_POINT_RULES,
  events,
  eventSignups,
  guildPointLedger,
  guilds,
  memberProfiles,
  type AppDatabase,
  type EventRow,
  type GuildPointLedgerRow,
  type GuildRow,
} from '@nth/db';
import {
  buildSeasonCarryOverEntries,
  computeSeasonBalances,
  computeVoiceCheckinDiff,
  type LedgerCategory,
  type MemberSeasonBalance,
  type PointRules,
} from '@nth/shared';

type DbExecutor = AppDatabase | Parameters<Parameters<AppDatabase['transaction']>[0]>[0];

export interface VoiceMemberLike {
  id?: string;
  bot?: boolean;
  user?: { id?: string; bot?: boolean } | null;
}

export interface VoiceChannelLike {
  id: string;
  type?: ChannelType | number;
  parentId?: string | null;
  members?:
    | ReadonlyMap<string, VoiceMemberLike>
    | { values: () => IterableIterator<VoiceMemberLike> }
    | {
        cache?:
          | ReadonlyMap<string, VoiceMemberLike>
          | { values: () => IterableIterator<VoiceMemberLike> }
          | readonly VoiceMemberLike[];
      }
    | readonly VoiceMemberLike[];
}

export interface GuildLike {
  channels?: {
    cache?:
      | ReadonlyMap<string, VoiceChannelLike>
      | { values: () => IterableIterator<VoiceChannelLike> }
      | readonly VoiceChannelLike[];
  } | null;
}

export interface VoiceCheckinResult {
  awardedCount: number;
  walkInCount: number;
  pendingNoShows: string[];
  skippedDuplicates: number;
}

export interface NoShowPenaltyResult {
  penalizedCount: number;
  skippedDuplicates: number;
}

export interface AdjustPointsResult {
  seasonKey: string;
  newEarnedPoints: number;
  newSpendablePoints: number;
}

export interface SeasonRolloverResult {
  previousSeason: string;
  newSeason: string;
  carriedUsers: number;
}

export interface LeaderboardRow extends MemberSeasonBalance {
  ign: string | null;
  seasonKey: string;
}

export interface MemberPointHistoryResult {
  seasonKey: string;
  balance: MemberSeasonBalance;
  entries: GuildPointLedgerRow[];
}

const ATTENDANCE_AWARD_CATEGORIES = new Set<LedgerCategory>(['BANG_CHIEN', 'SCRIM', 'BENCH']);

function extractIterableValues<T>(collection: unknown): T[] {
  if (!collection) {
    return [];
  }
  if (Array.isArray(collection)) {
    return collection as T[];
  }
  if (typeof collection === 'object') {
    if ('cache' in collection && (collection as { cache?: unknown }).cache) {
      return extractIterableValues<T>((collection as { cache?: unknown }).cache);
    }
    const maybeValues = (collection as { values?: unknown }).values;
    if (typeof maybeValues === 'function') {
      return [...(maybeValues.call(collection) as Iterable<T>)];
    }
    if (Symbol.iterator in collection) {
      return [...(collection as Iterable<T>)];
    }
  }
  return [];
}

function isVoiceChannelType(type: ChannelType | number | undefined): boolean {
  return type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice;
}

async function fetchGuildInTx(tx: DbExecutor, guildId: string): Promise<GuildRow | null> {
  const query = tx.select().from(guilds).where(eq(guilds.guildId, guildId));
  const rows =
    typeof (query as { limit?: unknown }).limit === 'function'
      ? await query.limit(1)
      : await query;
  return rows[0] ?? null;
}

async function lockAndFetchGuildInTx(tx: DbExecutor, guildId: string): Promise<GuildRow | null> {
  const query = tx.select().from(guilds).where(eq(guilds.guildId, guildId));
  const rows =
    typeof (query as { for?: unknown }).for === 'function'
      ? await (query as unknown as { for: (mode: 'update') => Promise<GuildRow[]> }).for('update')
      : await query;
  return rows[0] ?? null;
}

async function lockAndFetchEventInTx(
  tx: DbExecutor,
  guildId: string,
  eventId: string,
): Promise<EventRow | null> {
  const query = tx
    .select()
    .from(events)
    .where(and(eq(events.guildId, guildId), eq(events.id, eventId)));
  const rows =
    typeof (query as { for?: unknown }).for === 'function'
      ? await (query as unknown as { for: (mode: 'update') => Promise<EventRow[]> }).for('update')
      : await query;
  return rows[0] ?? null;
}

/**
 * Union non-bot Discord user IDs across explicit event `voiceChannelIds` and all Voice/Stage
 * channels under `voiceCategoryId`; when neither is configured, scan `fallbackChannelId`.
 */
export function collectEventVoiceMembers(
  guild: GuildLike,
  event: { voiceChannelIds: readonly string[]; voiceCategoryId?: string | null },
  fallbackChannelId?: string | null,
): Set<string> {
  const userIds = new Set<string>();
  const allChannels = extractIterableValues<VoiceChannelLike>(guild.channels?.cache);
  if (allChannels.length === 0) {
    return userIds;
  }

  const channelsById = new Map(allChannels.map((ch) => [ch.id, ch]));
  const explicitIds = event.voiceChannelIds.map((id) => id.trim()).filter(Boolean);
  const categoryId = event.voiceCategoryId?.trim() || null;

  const targetChannels: VoiceChannelLike[] = [];
  const seenChannelIds = new Set<string>();
  const addChannel = (channel: VoiceChannelLike | undefined) => {
    if (!channel || seenChannelIds.has(channel.id)) {
      return;
    }
    seenChannelIds.add(channel.id);
    targetChannels.push(channel);
  };

  for (const channelId of explicitIds) {
    const channel = channelsById.get(channelId);
    if (channel && (channel.type === undefined || isVoiceChannelType(channel.type))) {
      addChannel(channel);
    }
  }

  if (categoryId) {
    for (const channel of allChannels) {
      if (channel.parentId === categoryId && isVoiceChannelType(channel.type)) {
        addChannel(channel);
      }
    }
  }

  if (explicitIds.length === 0 && !categoryId && fallbackChannelId) {
    const fallbackChannel = channelsById.get(fallbackChannelId.trim());
    if (
      fallbackChannel &&
      (fallbackChannel.type === undefined || isVoiceChannelType(fallbackChannel.type))
    ) {
      addChannel(fallbackChannel);
    }
  }

  for (const channel of targetChannels) {
    const members = extractIterableValues<VoiceMemberLike>(channel.members);
    for (const member of members) {
      if (member.bot || member.user?.bot) {
        continue;
      }
      const memberId = member.user?.id ?? member.id;
      if (memberId) {
        userIds.add(memberId);
      }
    }
  }

  return userIds;
}

/**
 * Transactionally award attendance points and mark signup attendance statuses for voice
 * participants, strictly idempotent per `(event_id, discord_user_id, category)`.
 */
export async function executeVoiceCheckin(
  db: AppDatabase,
  input: {
    guildId: string;
    eventId: string;
    voiceUserIds: ReadonlySet<string>;
    officerId: string;
  },
): Promise<VoiceCheckinResult> {
  return db.transaction(async (tx) => {
    const event = await lockAndFetchEventInTx(tx, input.guildId, input.eventId);
    if (!event) {
      throw new Error(`Không tìm thấy sự kiện "${input.eventId}" trong bang hội.`);
    }
    if (event.status === 'CANCELLED') {
      throw new Error(`Sự kiện **${event.title}** đã bị hủy, không thể chấm công.`);
    }

    const guild = await fetchGuildInTx(tx, input.guildId);
    if (!guild) {
      throw new Error('Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước!');
    }

    const [signups, existingLedger, profiles] = await Promise.all([
      tx.select().from(eventSignups).where(eq(eventSignups.eventId, event.id)),
      tx.select().from(guildPointLedger).where(eq(guildPointLedger.eventId, event.id)),
      tx.select().from(memberProfiles).where(eq(memberProfiles.guildId, input.guildId)),
    ]);

    const alreadyAwardedUserIds = new Set<string>();
    const alreadyNoShowUserIds = new Set<string>();
    const existingPairs = new Set<string>();

    for (const row of existingLedger) {
      existingPairs.add(`${row.discordUserId}:${row.category}`);
      if (ATTENDANCE_AWARD_CATEGORIES.has(row.category)) {
        alreadyAwardedUserIds.add(row.discordUserId);
      }
      if (row.category === 'NO_SHOW') {
        alreadyNoShowUserIds.add(row.discordUserId);
      }
    }

    const rules = guild.pointRules ?? DEFAULT_POINT_RULES;
    const diff = computeVoiceCheckinDiff(
      signups.map((s) => ({ userId: s.discordUserId, status: s.status })),
      input.voiceUserIds,
      alreadyAwardedUserIds,
      event.eventType,
      rules,
    );

    const awardsToApply = [];
    const ledgerInserts: Array<typeof guildPointLedger.$inferInsert> = [];
    let extraSkipped = 0;

    for (const award of diff.toAward) {
      const pairKey = `${award.userId}:${award.category}`;
      if (existingPairs.has(pairKey)) {
        extraSkipped += 1;
        continue;
      }
      existingPairs.add(pairKey);
      awardsToApply.push(award);
      ledgerInserts.push({
        guildId: input.guildId,
        discordUserId: award.userId,
        eventId: event.id,
        seasonKey: guild.activeSeasonKey,
        deltaPoints: award.points,
        category: award.category,
        reason: award.wasWalkIn
          ? `Điểm danh Voice (Walk-in): ${event.title}`
          : `Điểm danh Voice: ${event.title}`,
        grantedBy: input.officerId,
      });
    }

    if (ledgerInserts.length > 0) {
      await tx.insert(guildPointLedger).values(ledgerInserts);
    }

    const profileByUser = new Map(profiles.map((p) => [p.discordUserId, p]));
    const now = new Date();

    for (const award of awardsToApply) {
      if (award.wasWalkIn) {
        const profile = profileByUser.get(award.userId);
        await tx
          .insert(eventSignups)
          .values({
            eventId: event.id,
            discordUserId: award.userId,
            classId: profile?.primaryClassId ?? null,
            status: 'CONFIRMED',
            attendanceStatus: award.attendanceStatus,
            note: 'Walk-in Voice Check-in',
            combatPowerSnapshot: profile?.combatPower ?? 0,
            signedAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [eventSignups.eventId, eventSignups.discordUserId],
            set: {
              attendanceStatus: award.attendanceStatus,
              updatedAt: now,
            },
          });
      } else {
        await tx
          .update(eventSignups)
          .set({
            attendanceStatus: award.attendanceStatus,
            updatedAt: now,
          })
          .where(
            and(
              eq(eventSignups.eventId, event.id),
              eq(eventSignups.discordUserId, award.userId),
            ),
          );
      }
    }

    const signupByUser = new Map(signups.map((s) => [s.discordUserId, s]));
    const pendingNoShows = diff.pendingNoShows.filter((userId) => {
      if (alreadyNoShowUserIds.has(userId)) {
        return false;
      }
      const signup = signupByUser.get(userId);
      return (
        !signup ||
        (signup.attendanceStatus !== 'PRESENT' &&
          signup.attendanceStatus !== 'LATE' &&
          signup.attendanceStatus !== 'NO_SHOW' &&
          signup.attendanceStatus !== 'EXCUSED')
      );
    });

    return {
      awardedCount: awardsToApply.length,
      walkInCount: awardsToApply.filter((a) => a.wasWalkIn).length,
      pendingNoShows,
      skippedDuplicates: diff.skippedDuplicates.length + extraSkipped,
    };
  });
}

/**
 * Transactionally apply `NO_SHOW` penalties for `CONFIRMED` signups who neither checked in as
 * `PRESENT`/`LATE` nor already received a `NO_SHOW` ledger entry for this event.
 */
export async function applyNoShowPenalties(
  db: AppDatabase,
  input: { guildId: string; eventId: string; officerId: string },
): Promise<NoShowPenaltyResult> {
  return db.transaction(async (tx) => {
    const event = await lockAndFetchEventInTx(tx, input.guildId, input.eventId);
    if (!event) {
      throw new Error(`Không tìm thấy sự kiện "${input.eventId}" trong bang hội.`);
    }
    if (event.status === 'CANCELLED') {
      throw new Error(`Sự kiện **${event.title}** đã bị hủy, không thể trừ điểm No-Show.`);
    }

    const guild = await fetchGuildInTx(tx, input.guildId);
    if (!guild) {
      throw new Error('Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước!');
    }

    const [signups, existingNoShows] = await Promise.all([
      tx.select().from(eventSignups).where(eq(eventSignups.eventId, event.id)),
      tx
        .select()
        .from(guildPointLedger)
        .where(
          and(
            eq(guildPointLedger.eventId, event.id),
            eq(guildPointLedger.category, 'NO_SHOW'),
          ),
        ),
    ]);

    const alreadyNoShowUsers = new Set(existingNoShows.map((row) => row.discordUserId));
    const rules = guild.pointRules ?? DEFAULT_POINT_RULES;
    const noShowDelta = rules.noShow > 0 ? -rules.noShow : rules.noShow;

    const toPenalize: string[] = [];
    let skippedDuplicates = 0;

    for (const signup of signups) {
      if (
        signup.status !== 'CONFIRMED' ||
        signup.attendanceStatus === 'PRESENT' ||
        signup.attendanceStatus === 'LATE' ||
        signup.attendanceStatus === 'EXCUSED'
      ) {
        continue;
      }
      if (alreadyNoShowUsers.has(signup.discordUserId)) {
        skippedDuplicates += 1;
        continue;
      }
      alreadyNoShowUsers.add(signup.discordUserId);
      toPenalize.push(signup.discordUserId);
    }

    if (toPenalize.length > 0) {
      await tx.insert(guildPointLedger).values(
        toPenalize.map((userId) => ({
          guildId: input.guildId,
          discordUserId: userId,
          eventId: event.id,
          seasonKey: guild.activeSeasonKey,
          deltaPoints: noShowDelta,
          category: 'NO_SHOW' as const,
          reason: `Vắng không phép (No-Show): ${event.title}`,
          grantedBy: input.officerId,
        })),
      );

      const now = new Date();
      for (const userId of toPenalize) {
        await tx
          .update(eventSignups)
          .set({
            attendanceStatus: 'NO_SHOW',
            updatedAt: now,
          })
          .where(and(eq(eventSignups.eventId, event.id), eq(eventSignups.discordUserId, userId)));
      }
    }

    return {
      penalizedCount: toPenalize.length,
      skippedDuplicates,
    };
  });
}

/**
 * Append a manual `BONUS`, `PENALTY`, or `REDEEM` entry to `guild_point_ledger` and return the
 * member's updated dual-metric balances for the active season.
 */
export async function adjustMemberPoints(
  db: AppDatabase,
  input: {
    guildId: string;
    discordUserId: string;
    deltaPoints: number;
    category: 'BONUS' | 'PENALTY' | 'REDEEM';
    reason: string;
    grantedBy: string;
  },
): Promise<AdjustPointsResult> {
  if (!Number.isInteger(input.deltaPoints) || input.deltaPoints === 0) {
    throw new Error('Số điểm điều chỉnh (`delta`) phải là số nguyên khác 0.');
  }
  const trimmedReason = input.reason.trim();
  if (!trimmedReason) {
    throw new Error('Lý do điều chỉnh điểm không được để trống.');
  }

  const normalizedDelta =
    input.category === 'BONUS'
      ? Math.abs(input.deltaPoints)
      : -Math.abs(input.deltaPoints);

  return db.transaction(async (tx) => {
    const guild = await lockAndFetchGuildInTx(tx, input.guildId);
    if (!guild) {
      throw new Error('Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước!');
    }

    const seasonKey = guild.activeSeasonKey;
    await tx.insert(guildPointLedger).values({
      guildId: input.guildId,
      discordUserId: input.discordUserId,
      eventId: null,
      seasonKey,
      deltaPoints: normalizedDelta,
      category: input.category,
      reason: trimmedReason,
      grantedBy: input.grantedBy,
    });

    const userSeasonRows = await tx
      .select()
      .from(guildPointLedger)
      .where(
        and(
          eq(guildPointLedger.guildId, input.guildId),
          eq(guildPointLedger.seasonKey, seasonKey),
          eq(guildPointLedger.discordUserId, input.discordUserId),
        ),
      );

    const balances = computeSeasonBalances(userSeasonRows, seasonKey);
    const updated = balances.get(input.discordUserId);

    return {
      seasonKey,
      newEarnedPoints: updated?.earnedPoints ?? 0,
      newSpendablePoints: updated?.spendablePoints ?? 0,
    };
  });
}

/**
 * Roll over the guild to `newSeasonKey`, carrying over positive `spendablePoints` as
 * `CARRY_OVER` rows unless `resetBalance` is `true`.
 */
export async function rolloverSeason(
  db: AppDatabase,
  input: {
    guildId: string;
    newSeasonKey: string;
    resetBalance: boolean;
    guildMasterId: string;
  },
): Promise<SeasonRolloverResult> {
  const newSeasonKey = input.newSeasonKey.trim();
  if (!newSeasonKey || newSeasonKey.length > 32) {
    throw new Error('Mã mùa giải (`season_key`) phải từ 1 đến 32 ký tự.');
  }

  return db.transaction(async (tx) => {
    const guild = await lockAndFetchGuildInTx(tx, input.guildId);
    if (!guild) {
      throw new Error('Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước!');
    }

    const previousSeason = guild.activeSeasonKey;
    if (previousSeason === newSeasonKey) {
      throw new Error(`Bang hội đang ở mùa \`${newSeasonKey}\` rồi. Hãy chọn mã mùa giải mới.`);
    }

    const prevEntries = await tx
      .select()
      .from(guildPointLedger)
      .where(
        and(
          eq(guildPointLedger.guildId, input.guildId),
          eq(guildPointLedger.seasonKey, previousSeason),
        ),
      );

    const balances = computeSeasonBalances(prevEntries, previousSeason);
    const plannedCarryOvers = buildSeasonCarryOverEntries(
      balances,
      newSeasonKey,
      input.resetBalance,
    );

    let entriesToInsert = plannedCarryOvers;
    if (plannedCarryOvers.length > 0) {
      const existingCarryOvers = await tx
        .select()
        .from(guildPointLedger)
        .where(
          and(
            eq(guildPointLedger.guildId, input.guildId),
            eq(guildPointLedger.seasonKey, newSeasonKey),
            eq(guildPointLedger.category, 'CARRY_OVER'),
          ),
        );
      const alreadyCarriedUsers = new Set(existingCarryOvers.map((row) => row.discordUserId));
      entriesToInsert = plannedCarryOvers.filter(
        (entry) => !alreadyCarriedUsers.has(entry.discordUserId),
      );
    }

    if (entriesToInsert.length > 0) {
      await tx.insert(guildPointLedger).values(
        entriesToInsert.map((entry) => ({
          guildId: input.guildId,
          discordUserId: entry.discordUserId,
          eventId: null,
          seasonKey: entry.seasonKey,
          deltaPoints: entry.deltaPoints,
          category: entry.category,
          reason: entry.reason,
          grantedBy: input.guildMasterId,
        })),
      );
    }

    await tx
      .update(guilds)
      .set({ activeSeasonKey: newSeasonKey })
      .where(eq(guilds.guildId, input.guildId));

    return {
      previousSeason,
      newSeason: newSeasonKey,
      carriedUsers: entriesToInsert.length,
    };
  });
}

/**
 * Aggregate dual-metric season point leaderboard sorted by `earnedPoints DESC`.
 */
export async function getSeasonLeaderboard(
  db: AppDatabase,
  guildId: string,
  seasonKey?: string,
): Promise<LeaderboardRow[]> {
  let targetSeason = seasonKey?.trim() || null;
  if (!targetSeason) {
    const guild = await fetchGuildInTx(db, guildId);
    targetSeason = guild?.activeSeasonKey ?? null;
  }
  if (!targetSeason) {
    return [];
  }

  const [ledgerRows, profileRows] = await Promise.all([
    db
      .select()
      .from(guildPointLedger)
      .where(
        and(
          eq(guildPointLedger.guildId, guildId),
          eq(guildPointLedger.seasonKey, targetSeason),
        ),
      ),
    db.select().from(memberProfiles).where(eq(memberProfiles.guildId, guildId)),
  ]);

  const ignByUser = new Map(profileRows.map((p) => [p.discordUserId, p.ign]));
  const balances = computeSeasonBalances(ledgerRows, targetSeason);

  const rows: LeaderboardRow[] = [...balances.values()].map((balance) => ({
    ...balance,
    ign: ignByUser.get(balance.discordUserId) ?? null,
    seasonKey: targetSeason,
  }));

  rows.sort(
    (a, b) =>
      b.earnedPoints - a.earnedPoints ||
      b.spendablePoints - a.spendablePoints ||
      a.discordUserId.localeCompare(b.discordUserId),
  );

  return rows;
}

/**
 * Fetch a member's latest ledger entries (default 15) along with active season dual-metric balance.
 */
export async function getMemberPointHistory(
  db: AppDatabase,
  guildId: string,
  discordUserId: string,
  limit = 15,
): Promise<MemberPointHistoryResult> {
  const guild = await fetchGuildInTx(db, guildId);
  if (!guild) {
    throw new Error('Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước!');
  }

  const query = db
    .select()
    .from(guildPointLedger)
    .where(
      and(
        eq(guildPointLedger.guildId, guildId),
        eq(guildPointLedger.discordUserId, discordUserId),
      ),
    );

  const allEntries: GuildPointLedgerRow[] =
    typeof (query as { orderBy?: unknown }).orderBy === 'function'
      ? await query.orderBy(desc(guildPointLedger.createdAt))
      : [...(await query)].sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        );

  const balances = computeSeasonBalances(allEntries, guild.activeSeasonKey);
  const balance = balances.get(discordUserId) ?? {
    discordUserId,
    earnedPoints: 0,
    spendablePoints: 0,
    bcCount: 0,
    scrimCount: 0,
    benchCount: 0,
    noShowCount: 0,
    adjustmentPoints: 0,
    redeemedPoints: 0,
  };

  return {
    seasonKey: guild.activeSeasonKey,
    balance,
    entries: allEntries.slice(0, Math.max(1, limit)),
  };
}

/**
 * Update a guild's configurable point rules (`guilds.point_rules`).
 */
export async function updateGuildPointRules(
  db: AppDatabase,
  guildId: string,
  patch: Partial<PointRules>,
): Promise<PointRules> {
  return db.transaction(async (tx) => {
    const guild = await lockAndFetchGuildInTx(tx, guildId);
    if (!guild) {
      throw new Error('Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước!');
    }

    const current = guild.pointRules ?? DEFAULT_POINT_RULES;
    const rawNoShow = patch.noShow ?? current.noShow;
    const normalizedNoShow = rawNoShow > 0 ? -rawNoShow : rawNoShow;

    const updated: PointRules = {
      bangChien: patch.bangChien ?? current.bangChien,
      scrim: patch.scrim ?? current.scrim,
      bench: patch.bench ?? current.bench,
      excused: patch.excused ?? current.excused,
      noShow: normalizedNoShow,
    };

    await tx
      .update(guilds)
      .set({ pointRules: updated })
      .where(eq(guilds.guildId, guildId));

    return updated;
  });
}
