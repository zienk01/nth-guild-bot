/**
 * Shared domain types for NTH Guild Bot across @nth/shared, @nth/db, and @nth/bot.
 */

export type MemberTier = 'GUILD_MASTER' | 'OFFICER' | 'MEMBER';

export type RoleGroup =
  | 'TANK'
  | 'MELEE_DPS'
  | 'RANGED_DPS'
  | 'ASSASSIN'
  | 'HEALER'
  | 'FLEX';

export type EventType =
  | 'BANG_CHIEN_60'
  | 'BANG_CHIEN_30'
  | 'SCRIM'
  | 'RAID_6'
  | 'CUSTOM';

export type MatchResult = 'WIN' | 'LOSS' | 'DRAW';

export type SignupStatus = 'CONFIRMED' | 'TENTATIVE' | 'BENCH' | 'ABSENT';

export type AttendanceStatus =
  | 'PENDING'
  | 'PRESENT'
  | 'LATE'
  | 'NO_SHOW'
  | 'EXCUSED';

export type LedgerCategory =
  | 'BANG_CHIEN'
  | 'SCRIM'
  | 'BENCH'
  | 'NO_SHOW'
  | 'BONUS'
  | 'PENALTY'
  | 'ADJUST'
  | 'REDEEM'
  | 'CARRY_OVER';

export interface PointRules {
  bangChien: number;
  scrim: number;
  bench: number;
  excused: number;
  noShow: number;
}
