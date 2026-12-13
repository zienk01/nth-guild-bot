import type { RoleGroup } from './types.js';

export interface BalanceCandidate {
  userId: string;
  roleGroup: RoleGroup;
  combatPower: number;
  signedAt: Date;
  classCode?: string;
}

export type SquadSlot = BalanceCandidate & {
  slotIndex: number;
  isLeader: boolean;
};

export interface BalancedSquad {
  squadIndex: number;
  members: SquadSlot[];
  totalCombatPower: number;
}

export interface BalancedRosterResult {
  squads: BalancedSquad[];
  reserves: BalanceCandidate[];
}

export interface BalanceConfig {
  maxPlayers: number;
  partySize: number;
  squadCount: number;
}

interface WorkingSquad {
  squadIndex: number;
  members: BalanceCandidate[];
  totalCombatPower: number;
  healerCount: number;
  hasFrontline: boolean;
}

function compareCandidates(a: BalanceCandidate, b: BalanceCandidate): number {
  if (b.combatPower !== a.combatPower) {
    return b.combatPower - a.combatPower;
  }
  const timeDiff = a.signedAt.getTime() - b.signedAt.getTime();
  if (timeDiff !== 0) {
    return timeDiff;
  }
  return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
}

function cloneCandidate(candidate: BalanceCandidate): BalanceCandidate {
  return { ...candidate };
}

function selectActiveAndReserves(
  sorted: readonly BalanceCandidate[],
  activeCapacity: number,
  squadCount: number,
): { activePool: BalanceCandidate[]; reserves: BalanceCandidate[] } {
  if (sorted.length <= activeCapacity) {
    return {
      activePool: sorted.map(cloneCandidate),
      reserves: [],
    };
  }

  const selectedIndices = new Set<number>();

  const reserveMatching = (
    predicate: (candidate: BalanceCandidate) => boolean,
    maxToTake: number,
  ): number => {
    const cap = Math.min(maxToTake, activeCapacity - selectedIndices.size);
    if (cap <= 0) {
      return 0;
    }
    let taken = 0;
    for (let i = 0; i < sorted.length && taken < cap; i++) {
      if (selectedIndices.has(i)) {
        continue;
      }
      if (predicate(sorted[i])) {
        selectedIndices.add(i);
        taken++;
      }
    }
    return taken;
  };

  // Reserve up to squadCount HEALERs, then up to squadCount frontline (TANK, else MELEE_DPS)
  reserveMatching((c) => c.roleGroup === 'HEALER', squadCount);
  const tanksTaken = reserveMatching((c) => c.roleGroup === 'TANK', squadCount);
  if (tanksTaken < squadCount) {
    reserveMatching((c) => c.roleGroup === 'MELEE_DPS', squadCount - tanksTaken);
  }
  // Fill remaining active slots by combatPower DESC, signedAt ASC, userId ASC
  reserveMatching(() => true, activeCapacity - selectedIndices.size);

  const activePool: BalanceCandidate[] = [];
  const reserves: BalanceCandidate[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (selectedIndices.has(i)) {
      activePool.push(cloneCandidate(sorted[i]));
    } else {
      reserves.push(cloneCandidate(sorted[i]));
    }
  }

  return { activePool, reserves };
}

function pickTargetSquad(
  squads: readonly WorkingSquad[],
  partySize: number,
  filter: (squad: WorkingSquad) => boolean,
): WorkingSquad | undefined {
  let best: WorkingSquad | undefined;
  for (const sq of squads) {
    if (sq.members.length >= partySize || !filter(sq)) {
      continue;
    }
    if (
      best === undefined ||
      sq.totalCombatPower < best.totalCombatPower ||
      (sq.totalCombatPower === best.totalCombatPower && sq.members.length < best.members.length) ||
      (sq.totalCombatPower === best.totalCombatPower &&
        sq.members.length === best.members.length &&
        sq.squadIndex < best.squadIndex)
    ) {
      best = sq;
    }
  }
  return best;
}

function assignToSquad(squad: WorkingSquad, candidate: BalanceCandidate): void {
  squad.members.push(candidate);
  squad.totalCombatPower += candidate.combatPower;
  if (candidate.roleGroup === 'HEALER') {
    squad.healerCount++;
  }
  if (candidate.roleGroup === 'TANK' || candidate.roleGroup === 'MELEE_DPS') {
    squad.hasFrontline = true;
  }
}

/**
 * Balance signups deterministically into fixed-size squads with healer/frontline coverage
 * and minimal combat-power spread, placing overflow signups into reserves.
 */
export function balanceSquads(
  signups: readonly BalanceCandidate[],
  config: BalanceConfig,
): BalancedRosterResult {
  const squadCount = Math.max(0, Math.floor(config.squadCount));
  const partySize = Math.max(0, Math.floor(config.partySize));
  const maxPlayers = Math.max(0, Math.floor(config.maxPlayers));
  const activeCapacity = Math.min(maxPlayers, partySize * squadCount);

  const sorted = [...signups].sort(compareCandidates);

  const workingSquads: WorkingSquad[] = Array.from({ length: squadCount }, (_, idx) => ({
    squadIndex: idx + 1,
    members: [],
    totalCombatPower: 0,
    healerCount: 0,
    hasFrontline: false,
  }));

  if (squadCount === 0 || activeCapacity === 0) {
    return {
      squads: workingSquads.map((sq) => ({
        squadIndex: sq.squadIndex,
        members: [],
        totalCombatPower: 0,
      })),
      reserves: sorted.map(cloneCandidate),
    };
  }

  const { activePool, reserves } = selectActiveAndReserves(sorted, activeCapacity, squadCount);
  const placed = new Set<number>();

  const distributeOnePerSquad = (
    rolePredicate: (candidate: BalanceCandidate) => boolean,
    squadPredicate: (squad: WorkingSquad) => boolean,
  ): void => {
    for (let i = 0; i < activePool.length; i++) {
      if (placed.has(i) || !rolePredicate(activePool[i])) {
        continue;
      }
      const target = pickTargetSquad(workingSquads, partySize, squadPredicate);
      if (!target) {
        break;
      }
      assignToSquad(target, activePool[i]);
      placed.add(i);
    }
  };

  // Phase A: one HEALER per squad (strongest healer into lowest-power squad without a healer)
  distributeOnePerSquad(
    (c) => c.roleGroup === 'HEALER',
    (sq) => sq.healerCount === 0,
  );

  // Phase B: one frontline per squad (TANK first, then MELEE_DPS fallback)
  distributeOnePerSquad(
    (c) => c.roleGroup === 'TANK',
    (sq) => !sq.hasFrontline,
  );
  distributeOnePerSquad(
    (c) => c.roleGroup === 'MELEE_DPS',
    (sq) => !sq.hasFrontline,
  );

  // Phase C: remaining DPS and extra healers/frontline sorted by combatPower DESC
  for (let i = 0; i < activePool.length; i++) {
    if (placed.has(i)) {
      continue;
    }
    const target = pickTargetSquad(workingSquads, partySize, () => true);
    if (!target) {
      break;
    }
    assignToSquad(target, activePool[i]);
    placed.add(i);
  }

  const squads: BalancedSquad[] = workingSquads.map((sq) => {
    const ordered = [...sq.members].sort(compareCandidates);
    const members: SquadSlot[] = ordered.map((member, idx) => ({
      ...member,
      slotIndex: idx + 1,
      isLeader: idx === 0,
    }));
    return {
      squadIndex: sq.squadIndex,
      members,
      totalCombatPower: sq.totalCombatPower,
    };
  });

  return { squads, reserves };
}
