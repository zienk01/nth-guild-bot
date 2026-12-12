import type {
  AttendanceStatus,
  EventType,
  LedgerCategory,
  PointRules,
  SignupStatus,
} from './types.js';

export interface LedgerRow {
  discordUserId: string;
  seasonKey: string;
  deltaPoints: number;
  category: LedgerCategory;
}

export interface MemberSeasonBalance {
  discordUserId: string;
  earnedPoints: number;
  spendablePoints: number;
  bcCount: number;
  scrimCount: number;
  benchCount: number;
  noShowCount: number;
  adjustmentPoints: number;
  redeemedPoints: number;
}

export interface SignupCheckinInput {
  userId: string;
  status: SignupStatus;
}

export interface CheckinAward {
  userId: string;
  points: number;
  category: LedgerCategory;
  attendanceStatus: AttendanceStatus;
  wasWalkIn: boolean;
}

export interface CheckinDiffResult {
  toAward: CheckinAward[];
  pendingNoShows: string[];
  skippedDuplicates: string[];
}

export interface SeasonCarryOverEntry {
  discordUserId: string;
  seasonKey: string;
  deltaPoints: number;
  category: 'CARRY_OVER';
  reason: string;
}

/**
 * Aggregate dual-metric season balances (earnedPoints vs spendablePoints) for a single seasonKey.
 */
export function computeSeasonBalances(
  entries: readonly LedgerRow[],
  seasonKey: string,
): Map<string, MemberSeasonBalance> {
  const balances = new Map<string, MemberSeasonBalance>();
  const redeemSums = new Map<string, number>();

  for (const entry of entries) {
    if (entry.seasonKey !== seasonKey) {
      continue;
    }

    let balance = balances.get(entry.discordUserId);
    if (!balance) {
      balance = {
        discordUserId: entry.discordUserId,
        earnedPoints: 0,
        spendablePoints: 0,
        bcCount: 0,
        scrimCount: 0,
        benchCount: 0,
        noShowCount: 0,
        adjustmentPoints: 0,
        redeemedPoints: 0,
      };
      balances.set(entry.discordUserId, balance);
    }

    balance.spendablePoints += entry.deltaPoints;

    if (entry.category !== 'REDEEM' && entry.category !== 'CARRY_OVER') {
      balance.earnedPoints += entry.deltaPoints;
    }

    switch (entry.category) {
      case 'BANG_CHIEN':
        balance.bcCount++;
        break;
      case 'SCRIM':
        balance.scrimCount++;
        break;
      case 'BENCH':
        balance.benchCount++;
        break;
      case 'NO_SHOW':
        balance.noShowCount++;
        break;
      case 'BONUS':
      case 'PENALTY':
      case 'ADJUST':
        balance.adjustmentPoints += entry.deltaPoints;
        break;
      case 'REDEEM':
        redeemSums.set(
          entry.discordUserId,
          (redeemSums.get(entry.discordUserId) ?? 0) + entry.deltaPoints,
        );
        break;
      case 'CARRY_OVER':
        break;
    }
  }

  for (const [userId, rawRedeemSum] of redeemSums) {
    const balance = balances.get(userId);
    if (balance) {
      balance.redeemedPoints = Math.abs(rawRedeemSum);
    }
  }

  return balances;
}

/**
 * Diff active voice participants against event signups and prior awards for idempotent check-in.
 */
export function computeVoiceCheckinDiff(
  signups: readonly SignupCheckinInput[],
  voiceUserIds: ReadonlySet<string>,
  alreadyAwardedUserIds: ReadonlySet<string>,
  eventType: EventType,
  rules: PointRules,
): CheckinDiffResult {
  const isBangChien = eventType.startsWith('BANG_CHIEN');
  const mainPoints = isBangChien ? rules.bangChien : rules.scrim;
  const mainCategory: LedgerCategory = isBangChien ? 'BANG_CHIEN' : 'SCRIM';

  const signupByUser = new Map<string, SignupCheckinInput>();
  for (const signup of signups) {
    signupByUser.set(signup.userId, signup);
  }

  const toAward: CheckinAward[] = [];
  const skippedDuplicates: string[] = [];

  for (const userId of voiceUserIds) {
    if (alreadyAwardedUserIds.has(userId)) {
      skippedDuplicates.push(userId);
      continue;
    }

    const signup = signupByUser.get(userId);
    if (!signup) {
      toAward.push({
        userId,
        points: mainPoints,
        category: mainCategory,
        attendanceStatus: 'PRESENT',
        wasWalkIn: true,
      });
      continue;
    }

    if (signup.status === 'BENCH') {
      toAward.push({
        userId,
        points: rules.bench,
        category: 'BENCH',
        attendanceStatus: 'PRESENT',
        wasWalkIn: false,
      });
      continue;
    }

    toAward.push({
      userId,
      points: mainPoints,
      category: mainCategory,
      attendanceStatus: signup.status === 'TENTATIVE' ? 'LATE' : 'PRESENT',
      wasWalkIn: false,
    });
  }

  const pendingNoShows: string[] = [];
  const seenNoShows = new Set<string>();
  for (const signup of signups) {
    if (
      signup.status === 'CONFIRMED' &&
      !voiceUserIds.has(signup.userId) &&
      !alreadyAwardedUserIds.has(signup.userId) &&
      !seenNoShows.has(signup.userId)
    ) {
      seenNoShows.add(signup.userId);
      pendingNoShows.push(signup.userId);
    }
  }

  return { toAward, pendingNoShows, skippedDuplicates };
}

/**
 * Generate CARRY_OVER ledger entries for members with positive spendable balances on season rollover.
 */
export function buildSeasonCarryOverEntries(
  balances: ReadonlyMap<string, MemberSeasonBalance>,
  newSeasonKey: string,
  resetBalance: boolean,
): SeasonCarryOverEntry[] {
  if (resetBalance) {
    return [];
  }

  const entries: SeasonCarryOverEntry[] = [];
  for (const balance of balances.values()) {
    if (balance.spendablePoints > 0) {
      entries.push({
        discordUserId: balance.discordUserId,
        seasonKey: newSeasonKey,
        deltaPoints: balance.spendablePoints,
        category: 'CARRY_OVER',
        reason: `Season carry-over into ${newSeasonKey}`,
      });
    }
  }
  return entries;
}
