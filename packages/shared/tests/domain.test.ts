import { describe, expect, it } from 'vitest';
import {
  balanceSquads,
  buildSeasonCarryOverEntries,
  chunkEmbedLines,
  computeSeasonBalances,
  computeVoiceCheckinDiff,
  groupFieldsIntoEmbedBuckets,
  hasRequiredTier,
  resolveMemberTier,
  type BalanceCandidate,
  type LedgerRow,
  type MemberTier,
  type PointRules,
} from '../src/index.js';

describe('permissions (RBAC)', () => {
  it('resolves GUILD_MASTER via role match or isAdmin, taking precedence over OFFICER', () => {
    expect(
      resolveMemberTier({
        roleIds: ['gm-role'],
        isAdmin: false,
        hasManageGuild: false,
        guildMasterRoleId: 'gm-role',
        officerRoleId: 'off-role',
      }),
    ).toBe('GUILD_MASTER');

    expect(
      resolveMemberTier({
        roleIds: ['off-role'],
        isAdmin: true,
        hasManageGuild: true,
        guildMasterRoleId: 'gm-role',
        officerRoleId: 'off-role',
      }),
    ).toBe('GUILD_MASTER');

    expect(
      resolveMemberTier({
        roleIds: ['gm-role', 'off-role'],
        isAdmin: false,
        hasManageGuild: true,
        guildMasterRoleId: 'gm-role',
        officerRoleId: 'off-role',
      }),
    ).toBe('GUILD_MASTER');
  });

  it('resolves OFFICER via role match or hasManageGuild', () => {
    expect(
      resolveMemberTier({
        roleIds: ['off-role'],
        isAdmin: false,
        hasManageGuild: false,
        guildMasterRoleId: 'gm-role',
        officerRoleId: 'off-role',
      }),
    ).toBe('OFFICER');

    expect(
      resolveMemberTier({
        roleIds: [],
        isAdmin: false,
        hasManageGuild: true,
        guildMasterRoleId: null,
        officerRoleId: null,
      }),
    ).toBe('OFFICER');
  });

  it('falls back to MEMBER when neither roles nor elevated permissions match', () => {
    expect(
      resolveMemberTier({
        roleIds: ['member-role', ''],
        isAdmin: false,
        hasManageGuild: false,
        guildMasterRoleId: null,
        officerRoleId: '',
      }),
    ).toBe('MEMBER');

    expect(
      resolveMemberTier({
        roleIds: ['other-role'],
        isAdmin: false,
        hasManageGuild: false,
      }),
    ).toBe('MEMBER');
  });

  it('enforces the full hasRequiredTier hierarchy matrix', () => {
    const tiers: MemberTier[] = ['MEMBER', 'OFFICER', 'GUILD_MASTER'];
    const matrix: Record<MemberTier, Record<MemberTier, boolean>> = {
      GUILD_MASTER: { GUILD_MASTER: true, OFFICER: true, MEMBER: true },
      OFFICER: { GUILD_MASTER: false, OFFICER: true, MEMBER: true },
      MEMBER: { GUILD_MASTER: false, OFFICER: false, MEMBER: true },
    };

    for (const actual of tiers) {
      for (const required of tiers) {
        expect(hasRequiredTier(actual, required)).toBe(matrix[actual][required]);
      }
    }
  });
});

describe('team-balancer (60v60 squad auto-balancer)', () => {
  it('balances 65 signups into 10 squads of 6 with healer/tank spread, balanced power, and 5 reserves', () => {
    const signups: BalanceCandidate[] = [
      ...Array.from({ length: 10 }, (_, i) => ({
        userId: `h${i}`,
        roleGroup: 'HEALER' as const,
        combatPower: 100_000 - i * 100,
        signedAt: new Date(1_000 + i),
        classCode: 'TO_VAN',
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        userId: `t${i}`,
        roleGroup: 'TANK' as const,
        combatPower: 95_000 - i * 100,
        signedAt: new Date(2_000 + i),
        classCode: 'THIET_Y',
      })),
      ...Array.from({ length: 45 }, (_, i) => ({
        userId: `d${i}`,
        roleGroup: 'RANGED_DPS' as const,
        combatPower: 120_000 - i * 500,
        signedAt: new Date(3_000 + i),
        classCode: 'THAN_TUONG',
      })),
    ];

    const snapshot = signups.map((s) => ({ ...s }));
    const res = balanceSquads(signups, { maxPlayers: 60, partySize: 6, squadCount: 10 });

    // Input must not be mutated
    expect(signups).toEqual(snapshot);

    expect(res.squads).toHaveLength(10);
    expect(res.squads.map((s) => s.squadIndex)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    for (const sq of res.squads) {
      expect(sq.members).toHaveLength(6);
      expect(sq.members.some((m) => m.roleGroup === 'HEALER')).toBe(true);
      expect(sq.members.some((m) => m.roleGroup === 'TANK')).toBe(true);
      expect(sq.members.map((m) => m.slotIndex)).toEqual([1, 2, 3, 4, 5, 6]);

      const leaders = sq.members.filter((m) => m.isLeader);
      expect(leaders).toHaveLength(1);
      const maxPower = Math.max(...sq.members.map((m) => m.combatPower));
      expect(leaders[0].combatPower).toBe(maxPower);

      const expectedSum = sq.members.reduce((sum, m) => sum + m.combatPower, 0);
      expect(sq.totalCombatPower).toBe(expectedSum);
    }

    const powers = res.squads.map((s) => s.totalCombatPower);
    const powerSpread = Math.max(...powers) - Math.min(...powers);
    expect(powerSpread).toBeLessThanOrEqual(5_000);

    expect(res.reserves).toHaveLength(5);
    expect(res.reserves.map((r) => r.userId)).toEqual(['d40', 'd41', 'd42', 'd43', 'd44']);
  });

  it('reserves healers and MELEE_DPS fallback frontline before filling active slots by combat power', () => {
    // 12 healers (last 2 are weak), 6 tanks, 6 melee_dps, 41 ranged_dps => 65 signups
    const signups: BalanceCandidate[] = [
      ...Array.from({ length: 10 }, (_, i) => ({
        userId: `h${i}`,
        roleGroup: 'HEALER' as const,
        combatPower: 90_000 - i * 100,
        signedAt: new Date(100 + i),
      })),
      { userId: 'h_weak_1', roleGroup: 'HEALER', combatPower: 50_000, signedAt: new Date(500) },
      { userId: 'h_weak_2', roleGroup: 'HEALER', combatPower: 49_000, signedAt: new Date(501) },
      ...Array.from({ length: 6 }, (_, i) => ({
        userId: `t${i}`,
        roleGroup: 'TANK' as const,
        combatPower: 85_000 - i * 100,
        signedAt: new Date(200 + i),
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        userId: `m${i}`,
        roleGroup: 'MELEE_DPS' as const,
        combatPower: 88_000 - i * 100,
        signedAt: new Date(300 + i),
      })),
      ...Array.from({ length: 41 }, (_, i) => ({
        userId: `r${i}`,
        roleGroup: 'RANGED_DPS' as const,
        combatPower: 110_000 - i * 500,
        signedAt: new Date(400 + i),
      })),
    ];

    const res = balanceSquads(signups, { maxPlayers: 60, partySize: 6, squadCount: 10 });
    expect(res.reserves).toHaveLength(5);
    // The 2 weak extra healers should be in reserves, while every squad still got 1 healer and 1 frontline
    const reserveIds = res.reserves.map((r) => r.userId);
    expect(reserveIds).toContain('h_weak_1');
    expect(reserveIds).toContain('h_weak_2');

    for (const sq of res.squads) {
      expect(sq.members.some((m) => m.roleGroup === 'HEALER')).toBe(true);
      expect(
        sq.members.some((m) => m.roleGroup === 'TANK' || m.roleGroup === 'MELEE_DPS'),
      ).toBe(true);
    }
  });

  it('breaks ties deterministically by signedAt ASC then userId ASC', () => {
    const signups: BalanceCandidate[] = [
      { userId: 'u_late', roleGroup: 'ASSASSIN', combatPower: 100_000, signedAt: new Date(3_000) },
      { userId: 'u_b', roleGroup: 'ASSASSIN', combatPower: 100_000, signedAt: new Date(1_000) },
      { userId: 'u_a', roleGroup: 'ASSASSIN', combatPower: 100_000, signedAt: new Date(1_000) },
      { userId: 'u_mid', roleGroup: 'FLEX', combatPower: 100_000, signedAt: new Date(2_000) },
    ];

    const res = balanceSquads(signups, { maxPlayers: 2, partySize: 2, squadCount: 1 });
    expect(res.squads[0].members.map((m) => m.userId)).toEqual(['u_a', 'u_b']);
    expect(res.squads[0].members[0].isLeader).toBe(true);
    expect(res.squads[0].members[1].isLeader).toBe(false);
    expect(res.reserves.map((r) => r.userId)).toEqual(['u_mid', 'u_late']);
  });

  it('handles empty and partial rosters (< 6 players) cleanly', () => {
    const empty = balanceSquads([], { maxPlayers: 60, partySize: 6, squadCount: 10 });
    expect(empty.squads).toHaveLength(10);
    expect(empty.reserves).toEqual([]);
    for (const sq of empty.squads) {
      expect(sq.members).toEqual([]);
      expect(sq.totalCombatPower).toBe(0);
    }

    const partial = balanceSquads(
      [
        { userId: 'p1', roleGroup: 'HEALER', combatPower: 80_000, signedAt: new Date(1) },
        { userId: 'p2', roleGroup: 'TANK', combatPower: 90_000, signedAt: new Date(2) },
        { userId: 'p3', roleGroup: 'RANGED_DPS', combatPower: 95_000, signedAt: new Date(3) },
      ],
      { maxPlayers: 60, partySize: 6, squadCount: 4 },
    );

    expect(partial.squads).toHaveLength(4);
    expect(partial.reserves).toEqual([]);
    const nonEmpty = partial.squads.filter((s) => s.members.length > 0);
    expect(nonEmpty).toHaveLength(3);
    for (const sq of nonEmpty) {
      expect(sq.members).toHaveLength(1);
      expect(sq.members[0].slotIndex).toBe(1);
      expect(sq.members[0].isLeader).toBe(true);
    }
    const emptySquads = partial.squads.filter((s) => s.members.length === 0);
    expect(emptySquads).toHaveLength(1);
    expect(emptySquads[0].totalCombatPower).toBe(0);
  });

  it('respects maxPlayers when maxPlayers < partySize * squadCount (e.g. Bang Chiến 30)', () => {
    const signups: BalanceCandidate[] = Array.from({ length: 35 }, (_, i) => ({
      userId: `u${i}`,
      roleGroup: i < 5 ? ('HEALER' as const) : ('RANGED_DPS' as const),
      combatPower: 100_000 - i * 100,
      signedAt: new Date(i),
    }));

    const res = balanceSquads(signups, { maxPlayers: 30, partySize: 6, squadCount: 10 });
    const activeCount = res.squads.reduce((sum, s) => sum + s.members.length, 0);
    expect(activeCount).toBe(30);
    expect(res.reserves).toHaveLength(5);
  });

  it('balances extra healers in Phase C and falls back to MELEE_DPS when zero tanks exist', () => {
    const signups: BalanceCandidate[] = [
      ...Array.from({ length: 6 }, (_, i) => ({
        userId: `h${i}`,
        roleGroup: 'HEALER' as const,
        combatPower: 100_000 - i * 1_000,
        signedAt: new Date(10 + i),
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        userId: `m${i}`,
        roleGroup: 'MELEE_DPS' as const,
        combatPower: 95_000 - i * 1_000,
        signedAt: new Date(20 + i),
      })),
      ...Array.from({ length: 14 }, (_, i) => ({
        userId: `r${i}`,
        roleGroup: 'RANGED_DPS' as const,
        combatPower: 90_000 - i * 500,
        signedAt: new Date(30 + i),
      })),
    ];

    const res = balanceSquads(signups, { maxPlayers: 24, partySize: 6, squadCount: 4 });
    expect(res.reserves).toEqual([]);
    for (const sq of res.squads) {
      expect(sq.members).toHaveLength(6);
      expect(sq.members.some((m) => m.roleGroup === 'HEALER')).toBe(true);
      expect(sq.members.some((m) => m.roleGroup === 'MELEE_DPS')).toBe(true);
    }
    const powers = res.squads.map((s) => s.totalCombatPower);
    expect(Math.max(...powers) - Math.min(...powers)).toBeLessThanOrEqual(4_000);
  });
});

describe('points (dual-metric balances, voice check-in diff, season carry-over)', () => {
  it('separates earnedPoints from spendablePoints and isolates entries by seasonKey', () => {
    const entries: LedgerRow[] = [
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: 20, category: 'CARRY_OVER' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: 10, category: 'BANG_CHIEN' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: -15, category: 'REDEEM' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: 5, category: 'SCRIM' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: 5, category: 'BENCH' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: -5, category: 'NO_SHOW' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: 8, category: 'BONUS' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: -3, category: 'PENALTY' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: 2, category: 'ADJUST' },
      // Previous season should be completely ignored
      { discordUserId: 'u1', seasonKey: '2026-11', deltaPoints: 999, category: 'BANG_CHIEN' },
      { discordUserId: 'u2', seasonKey: '2026-11', deltaPoints: 50, category: 'BANG_CHIEN' },
    ];

    const map = computeSeasonBalances(entries, '2026-12');
    expect(map.has('u2')).toBe(false);

    const u1 = map.get('u1');
    expect(u1).toEqual({
      discordUserId: 'u1',
      earnedPoints: 22, // 10 + 5 + 5 - 5 + 8 - 3 + 2 (excludes CARRY_OVER +20 and REDEEM -15)
      spendablePoints: 27, // 20 + 10 - 15 + 5 + 5 - 5 + 8 - 3 + 2
      bcCount: 1,
      scrimCount: 1,
      benchCount: 1,
      noShowCount: 1,
      adjustmentPoints: 7, // 8 - 3 + 2
      redeemedPoints: 15,
    });
  });

  it('computes voice check-in diff with idempotency, walk-ins, bench, tentative, absent, and pendingNoShows', () => {
    const rules: PointRules = {
      bangChien: 10,
      scrim: 5,
      bench: 5,
      excused: 0,
      noShow: -5,
    };

    const diff = computeVoiceCheckinDiff(
      [
        { userId: 'u_dup', status: 'CONFIRMED' },
        { userId: 'u_confirmed_miss', status: 'CONFIRMED' },
        { userId: 'u_confirmed_already', status: 'CONFIRMED' },
        { userId: 'u_bench_in', status: 'BENCH' },
        { userId: 'u_bench_miss', status: 'BENCH' },
        { userId: 'u_tentative_in', status: 'TENTATIVE' },
        { userId: 'u_tentative_miss', status: 'TENTATIVE' },
        { userId: 'u_absent_in', status: 'ABSENT' },
        { userId: 'u_absent_miss', status: 'ABSENT' },
      ],
      new Set(['u_dup', 'u_bench_in', 'u_tentative_in', 'u_absent_in', 'u_walkin']),
      new Set(['u_dup', 'u_confirmed_already']),
      'BANG_CHIEN_60',
      rules,
    );

    expect(diff.skippedDuplicates).toEqual(['u_dup']);
    expect(diff.toAward).toEqual([
      {
        userId: 'u_bench_in',
        points: 5,
        category: 'BENCH',
        attendanceStatus: 'PRESENT',
        wasWalkIn: false,
      },
      {
        userId: 'u_tentative_in',
        points: 10,
        category: 'BANG_CHIEN',
        attendanceStatus: 'LATE',
        wasWalkIn: false,
      },
      {
        userId: 'u_absent_in',
        points: 10,
        category: 'BANG_CHIEN',
        attendanceStatus: 'PRESENT',
        wasWalkIn: false,
      },
      {
        userId: 'u_walkin',
        points: 10,
        category: 'BANG_CHIEN',
        attendanceStatus: 'PRESENT',
        wasWalkIn: true,
      },
    ]);
    expect(diff.pendingNoShows).toEqual(['u_confirmed_miss']);
  });

  it('uses bangChien rules for BANG_CHIEN_30 and scrim rules for non-BANG_CHIEN events', () => {
    const rules: PointRules = { bangChien: 10, scrim: 6, bench: 4, excused: 0, noShow: -5 };
    const scrimDiff = computeVoiceCheckinDiff(
      [{ userId: 'u1', status: 'CONFIRMED' }],
      new Set(['u1']),
      new Set(),
      'SCRIM',
      rules,
    );

    expect(scrimDiff.toAward).toEqual([
      {
        userId: 'u1',
        points: 6,
        category: 'SCRIM',
        attendanceStatus: 'PRESENT',
        wasWalkIn: false,
      },
    ]);

    const bc30Diff = computeVoiceCheckinDiff(
      [{ userId: 'u2', status: 'CONFIRMED' }],
      new Set(['u2']),
      new Set(),
      'BANG_CHIEN_30',
      rules,
    );

    expect(bc30Diff.toAward).toEqual([
      {
        userId: 'u2',
        points: 10,
        category: 'BANG_CHIEN',
        attendanceStatus: 'PRESENT',
        wasWalkIn: false,
      },
    ]);
  });

  it('builds season carry-over entries only for positive balances unless resetBalance is true', () => {
    const balances = computeSeasonBalances(
      [
        { discordUserId: 'u_pos', seasonKey: '2026-12', deltaPoints: 25, category: 'BANG_CHIEN' },
        { discordUserId: 'u_pos', seasonKey: '2026-12', deltaPoints: -5, category: 'REDEEM' },
        { discordUserId: 'u_zero', seasonKey: '2026-12', deltaPoints: 10, category: 'BANG_CHIEN' },
        { discordUserId: 'u_zero', seasonKey: '2026-12', deltaPoints: -10, category: 'REDEEM' },
        { discordUserId: 'u_neg', seasonKey: '2026-12', deltaPoints: -5, category: 'NO_SHOW' },
      ],
      '2026-12',
    );

    const carried = buildSeasonCarryOverEntries(balances, '2027-01', false);
    expect(carried).toHaveLength(1);
    expect(carried[0]).toMatchObject({
      discordUserId: 'u_pos',
      seasonKey: '2027-01',
      deltaPoints: 20,
      category: 'CARRY_OVER',
    });
    expect(carried[0].reason.length).toBeGreaterThan(0);

    const reset = buildSeasonCarryOverEntries(balances, '2027-01', true);
    expect(reset).toEqual([]);
  });
});

describe('embed-paginator', () => {
  it('chunks 60 long roster lines cleanly below the 1000-char field limit without losing lines', () => {
    const lines = Array.from(
      { length: 60 },
      (_, i) => `<:thiet_y:123456789012345678> **Player_${i}** — 150,000 CL`,
    );

    const chunks = chunkEmbedLines(lines, 1000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 1000)).toBe(true);
    expect(chunks.join('\n').split('\n')).toEqual(lines);
  });

  it('returns empty array for empty input and truncates pathological 1500-char line cleanly with ellipsis', () => {
    expect(chunkEmbedLines([])).toEqual([]);

    const longLine = 'A'.repeat(1_500);
    const chunks = chunkEmbedLines([longLine, 'short line'], 1000);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].length).toBe(1000);
    expect(chunks[0].endsWith('…')).toBe(true);
    expect(chunks[1]).toBe('short line');

    // Also enforces Discord's hard 1024-char cap even if caller passes a higher number
    const capped = chunkEmbedLines([longLine], 1500);
    expect(capped[0].length).toBe(1024);
    expect(capped[0].endsWith('…')).toBe(true);
  });

  it('groups fields into embed buckets respecting 25-field and 5600-char caps', () => {
    expect(groupFieldsIntoEmbedBuckets([])).toEqual([]);

    // 30 small fields -> split by 25-field cap into [25, 5]
    const manyFields = Array.from({ length: 30 }, (_, i) => ({
      name: `Field ${i}`,
      value: 'ok',
    }));
    const fieldBuckets = groupFieldsIntoEmbedBuckets(manyFields);
    expect(fieldBuckets).toHaveLength(2);
    expect(fieldBuckets[0]).toHaveLength(25);
    expect(fieldBuckets[1]).toHaveLength(5);

    // 6 heavy fields of 1000 chars each (with default 400 overhead inside 5600 maxEmbedChars -> max 5200 field chars)
    const heavyFields = Array.from({ length: 6 }, (_, i) => ({
      name: `Sq ${i + 1}`,
      value: 'x'.repeat(1_000 - `Sq ${i + 1}`.length),
    }));
    const charBuckets = groupFieldsIntoEmbedBuckets(heavyFields);
    expect(charBuckets).toHaveLength(2);
    expect(charBuckets[0]).toHaveLength(5);
    expect(charBuckets[1]).toHaveLength(1);
    for (const bucket of charBuckets) {
      const totalChars =
        400 + bucket.reduce((sum, f) => sum + f.name.length + f.value.length, 0);
      expect(totalChars).toBeLessThanOrEqual(5600);
    }

    // Custom options override
    const customBuckets = groupFieldsIntoEmbedBuckets(
      [
        { name: 'A', value: '123456789' }, // 10 chars
        { name: 'B', value: '123456789' }, // 10 chars
        { name: 'C', value: '123456789' }, // 10 chars
      ],
      { maxEmbedChars: 35, maxFieldsPerEmbed: 2, overheadChars: 15 },
    );
    expect(customBuckets.map((b) => b.map((f) => f.name))).toEqual([['A', 'B'], ['C']]);
  });
});
