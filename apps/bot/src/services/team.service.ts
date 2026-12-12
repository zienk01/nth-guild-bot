import { and, asc, eq, gt } from 'drizzle-orm';
import { EmbedBuilder } from 'discord.js';
import {
  events,
  eventSignups,
  eventSquads,
  gameClasses,
  memberProfiles,
  squadAssignments,
  type AppDatabase,
  type EventRow,
  type EventSquadRow,
} from '@nth/db';
import {
  balanceSquads,
  chunkEmbedLines,
  groupFieldsIntoEmbedBuckets,
  type BalanceCandidate,
  type BalancedRosterResult,
  type RoleGroup,
} from '@nth/shared';
import { BONG_NGOO_ACCENT_COLOR } from '../commands/helpers.js';

export const DEFAULT_LANE_ROLES = [
  'OFFENSE',
  'OFFENSE',
  'DEFENSE',
  'DEFENSE',
  'FLANK',
  'TOWER',
] as const;

const MAX_EMBED_JSON_CHARS = 5900;
const MAX_FIELD_LINE_CHARS = 900;

export interface MemberView {
  discordUserId: string;
  ign?: string | null;
  classEmoji?: string | null;
  classCode?: string | null;
  classNameVi?: string | null;
  roleGroup?: RoleGroup | null;
  combatPower: number;
  slotIndex?: number;
  isLeader?: boolean;
}

export interface SquadView {
  squadIndex: number;
  name?: string | null;
  laneRole?: string | null;
  maxSlots: number;
  members: MemberView[];
}

export interface EventTeamRosterSnapshot {
  event: EventRow;
  squads: SquadView[];
  reserves: MemberView[];
}

type DbExecutor = AppDatabase | Parameters<Parameters<AppDatabase['transaction']>[0]>[0];

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars <= 1) {
    return '…'.slice(0, maxChars);
  }
  return `${text.slice(0, maxChars - 1)}…`;
}

/**
 * Find the lowest open 1-based slot index in `[1..maxSlots]`, or `null` when full.
 */
export function findLowestOpenSlotIndex(
  occupiedSlots: readonly number[],
  maxSlots: number,
): number | null {
  const cap = Math.max(0, Math.floor(maxSlots));
  const occupied = new Set(occupiedSlots);
  for (let slot = 1; slot <= cap; slot++) {
    if (!occupied.has(slot)) {
      return slot;
    }
  }
  return null;
}

async function initEventSquadsInTx(
  tx: DbExecutor,
  event: EventRow,
  options?: { squadCount?: number; partySize?: number },
): Promise<EventSquadRow[]> {
  const partySize = Math.max(1, Math.floor(options?.partySize ?? event.partySize ?? 6));
  const defaultSquadCount = Math.max(1, Math.ceil(event.maxPlayers / partySize));
  const squadCount = Math.max(1, Math.floor(options?.squadCount ?? defaultSquadCount));

  await tx
    .delete(eventSquads)
    .where(and(eq(eventSquads.eventId, event.id), gt(eventSquads.squadIndex, squadCount)));

  if (options?.partySize !== undefined) {
    await tx
      .delete(squadAssignments)
      .where(and(eq(squadAssignments.eventId, event.id), gt(squadAssignments.slotIndex, partySize)));
  }

  const createdOrUpdated: EventSquadRow[] = [];
  for (let squadIndex = 1; squadIndex <= squadCount; squadIndex++) {
    const laneRole = DEFAULT_LANE_ROLES[(squadIndex - 1) % DEFAULT_LANE_ROLES.length]!;
    const name = `Tổ Đội ${squadIndex}`;

    const upserted = await tx
      .insert(eventSquads)
      .values({
        eventId: event.id,
        squadIndex,
        name,
        laneRole,
        maxSlots: partySize,
      })
      .onConflictDoUpdate({
        target: [eventSquads.eventId, eventSquads.squadIndex],
        set: {
          name,
          laneRole,
          maxSlots: partySize,
        },
      })
      .returning();

    const row = upserted[0];
    if (!row) {
      throw new Error(`Failed to initialize event squad #${squadIndex}`);
    }
    createdOrUpdated.push(row);
  }

  return createdOrUpdated;
}

/**
 * Initialize squads `1..N` for an event with cycling lane roles inside a transaction.
 */
export async function initEventSquads(
  db: AppDatabase,
  eventId: string,
  options?: { squadCount?: number; partySize?: number },
): Promise<EventSquadRow[]> {
  return db.transaction(async (tx) => {
    const eventRows = await tx.select().from(events).where(eq(events.id, eventId));
    const event = eventRows[0];
    if (!event) {
      throw new Error(`Không tìm thấy sự kiện với ID "${eventId}".`);
    }
    return initEventSquadsInTx(tx, event, options);
  });
}

/**
 * Ensure squads exist, run deterministic squad balancing on `CONFIRMED` signups,
 * and persist all assignments atomically inside `db.transaction`.
 */
export async function autoBalanceAndSaveSquads(
  db: AppDatabase,
  eventId: string,
  officerId: string,
): Promise<BalancedRosterResult> {
  return db.transaction(async (tx) => {
    const eventRows = await tx.select().from(events).where(eq(events.id, eventId));
    const event = eventRows[0];
    if (!event) {
      throw new Error(`Không tìm thấy sự kiện với ID "${eventId}".`);
    }

    const existingSquadsQuery = tx
      .select()
      .from(eventSquads)
      .where(eq(eventSquads.eventId, eventId));
    let squads: EventSquadRow[] =
      typeof (existingSquadsQuery as { orderBy?: unknown }).orderBy === 'function'
        ? await existingSquadsQuery.orderBy(asc(eventSquads.squadIndex))
        : await existingSquadsQuery;

    if (squads.length === 0) {
      squads = await initEventSquadsInTx(tx, event);
    } else {
      squads = [...squads].sort((a, b) => a.squadIndex - b.squadIndex);
    }

    const squadCount = squads.length;
    const partySize = Math.max(1, squads[0]?.maxSlots ?? event.partySize ?? 6);

    const signupsQuery = tx
      .select()
      .from(eventSignups)
      .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.status, 'CONFIRMED')));
    const confirmedSignups =
      typeof (signupsQuery as { orderBy?: unknown }).orderBy === 'function'
        ? await signupsQuery.orderBy(asc(eventSignups.signedAt))
        : await signupsQuery;

    const [classRows, profileRows] = await Promise.all([
      tx.select().from(gameClasses).where(eq(gameClasses.guildId, event.guildId)),
      tx.select().from(memberProfiles).where(eq(memberProfiles.guildId, event.guildId)),
    ]);

    const classById = new Map(classRows.map((c) => [c.id, c]));
    const profileByUserId = new Map(profileRows.map((p) => [p.discordUserId, p]));

    const candidates: BalanceCandidate[] = confirmedSignups.map((signup) => {
      const profile = profileByUserId.get(signup.discordUserId);
      const resolvedClassId = signup.classId ?? profile?.primaryClassId ?? null;
      const cls = resolvedClassId ? classById.get(resolvedClassId) : undefined;
      const combatPower =
        signup.combatPowerSnapshot > 0 ? signup.combatPowerSnapshot : (profile?.combatPower ?? 0);

      return {
        userId: signup.discordUserId,
        roleGroup: cls?.roleGroup ?? 'FLEX',
        combatPower,
        signedAt: signup.signedAt,
        classCode: cls?.code,
      };
    });

    const result = balanceSquads(candidates, {
      maxPlayers: event.maxPlayers,
      partySize,
      squadCount,
    });

    await tx.delete(squadAssignments).where(eq(squadAssignments.eventId, eventId));

    const squadIdByIndex = new Map(squads.map((sq) => [sq.squadIndex, sq.id]));
    const rowsToInsert: Array<typeof squadAssignments.$inferInsert> = [];

    for (const balancedSquad of result.squads) {
      const targetSquad =
        squadIdByIndex.get(balancedSquad.squadIndex) ?? squads[balancedSquad.squadIndex - 1]?.id;
      if (!targetSquad) {
        continue;
      }

      for (const member of balancedSquad.members) {
        rowsToInsert.push({
          eventId,
          squadId: targetSquad,
          discordUserId: member.userId,
          slotIndex: member.slotIndex,
          isLeader: member.isLeader,
          assignedBy: officerId,
        });
      }
    }

    if (rowsToInsert.length > 0) {
      await tx.insert(squadAssignments).values(rowsToInsert);
    }

    return result;
  });
}

/**
 * Atomically move (or add) a member into `targetSquadIndex`, freeing any previous slot,
 * claiming the lowest open `slot_index` in `1..max_slots`, and updating `is_leader`.
 */
export async function moveMemberToSquad(
  db: AppDatabase,
  input: {
    eventId: string;
    userId: string;
    targetSquadIndex: number;
    isLeader?: boolean;
    officerId: string;
  },
): Promise<{ squadIndex: number; slotIndex: number }> {
  if (!Number.isInteger(input.targetSquadIndex) || input.targetSquadIndex < 1) {
    throw new Error('Số thứ tự tổ đội (`squad`) phải là số nguyên >= 1.');
  }

  return db.transaction(async (tx) => {
    const targetSquadRows = await tx
      .select()
      .from(eventSquads)
      .where(
        and(
          eq(eventSquads.eventId, input.eventId),
          eq(eventSquads.squadIndex, input.targetSquadIndex),
        ),
      );
    const targetSquad = targetSquadRows[0];
    if (!targetSquad) {
      throw new Error(
        `Chưa có Tổ Đội ${input.targetSquadIndex} cho sự kiện này. Hãy chạy \`/team init\` trước nhé.`,
      );
    }

    const existingRows = await tx
      .select()
      .from(squadAssignments)
      .where(
        and(
          eq(squadAssignments.eventId, input.eventId),
          eq(squadAssignments.discordUserId, input.userId),
        ),
      );
    const existing = existingRows[0] ?? null;
    const sameSquad = existing?.squadId === targetSquad.id;

    let slotIndex: number | null;
    if (sameSquad) {
      await tx.delete(squadAssignments).where(eq(squadAssignments.id, existing.id));
      const targetAssignments = await tx
        .select()
        .from(squadAssignments)
        .where(eq(squadAssignments.squadId, targetSquad.id));
      slotIndex = findLowestOpenSlotIndex(
        targetAssignments.map((a) => a.slotIndex),
        targetSquad.maxSlots,
      );
    } else {
      const targetAssignments = await tx
        .select()
        .from(squadAssignments)
        .where(eq(squadAssignments.squadId, targetSquad.id));
      slotIndex = findLowestOpenSlotIndex(
        targetAssignments.map((a) => a.slotIndex),
        targetSquad.maxSlots,
      );
      if (slotIndex === null) {
        throw new Error(
          `Tổ Đội ${targetSquad.squadIndex} đã đầy (${targetAssignments.length}/${targetSquad.maxSlots} vị trí).`,
        );
      }
      if (existing) {
        await tx.delete(squadAssignments).where(eq(squadAssignments.id, existing.id));
      }
    }

    if (slotIndex === null) {
      throw new Error(`Tổ Đội ${targetSquad.squadIndex} không còn vị trí trống hợp lệ.`);
    }

    const resolvedIsLeader =
      input.isLeader !== undefined ? input.isLeader : sameSquad ? existing.isLeader : false;

    if (resolvedIsLeader) {
      await tx
        .update(squadAssignments)
        .set({ isLeader: false })
        .where(eq(squadAssignments.squadId, targetSquad.id));
    }

    await tx.insert(squadAssignments).values({
      eventId: input.eventId,
      squadId: targetSquad.id,
      discordUserId: input.userId,
      slotIndex,
      isLeader: resolvedIsLeader,
      assignedBy: input.officerId,
    });

    return {
      squadIndex: targetSquad.squadIndex,
      slotIndex,
    };
  });
}

/**
 * Load an event's persisted squads, assignments, and unassigned confirmed reserves for rendering.
 */
export async function loadEventTeamRoster(
  db: AppDatabase,
  eventId: string,
): Promise<EventTeamRosterSnapshot | null> {
  const eventRows = await db.select().from(events).where(eq(events.id, eventId));
  const event = eventRows[0];
  if (!event) {
    return null;
  }

  const squadsQuery = db.select().from(eventSquads).where(eq(eventSquads.eventId, eventId));
  const squadRows =
    typeof (squadsQuery as { orderBy?: unknown }).orderBy === 'function'
      ? await squadsQuery.orderBy(asc(eventSquads.squadIndex))
      : await squadsQuery;

  const assignmentsQuery = db
    .select()
    .from(squadAssignments)
    .where(eq(squadAssignments.eventId, eventId));
  const assignmentRows =
    typeof (assignmentsQuery as { orderBy?: unknown }).orderBy === 'function'
      ? await assignmentsQuery.orderBy(asc(squadAssignments.slotIndex))
      : await assignmentsQuery;

  const signupsQuery = db
    .select()
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.status, 'CONFIRMED')));
  const confirmedSignups =
    typeof (signupsQuery as { orderBy?: unknown }).orderBy === 'function'
      ? await signupsQuery.orderBy(asc(eventSignups.signedAt))
      : await signupsQuery;

  const [classRows, profileRows] = await Promise.all([
    db.select().from(gameClasses).where(eq(gameClasses.guildId, event.guildId)),
    db.select().from(memberProfiles).where(eq(memberProfiles.guildId, event.guildId)),
  ]);

  const classById = new Map(classRows.map((c) => [c.id, c]));
  const profileByUserId = new Map(profileRows.map((p) => [p.discordUserId, p]));
  const signupByUserId = new Map(confirmedSignups.map((s) => [s.discordUserId, s]));

  const buildMemberView = (
    userId: string,
    slotIndex?: number,
    isLeader?: boolean,
  ): MemberView => {
    const signup = signupByUserId.get(userId);
    const profile = profileByUserId.get(userId);
    const resolvedClassId = signup?.classId ?? profile?.primaryClassId ?? null;
    const cls = resolvedClassId ? classById.get(resolvedClassId) : undefined;
    const combatPower =
      signup && signup.combatPowerSnapshot > 0
        ? signup.combatPowerSnapshot
        : (profile?.combatPower ?? 0);

    return {
      discordUserId: userId,
      ign: profile?.ign ?? null,
      classEmoji: cls?.emojiMarkup ?? '❔',
      classCode: cls?.code ?? null,
      classNameVi: cls?.nameVi ?? null,
      roleGroup: cls?.roleGroup ?? null,
      combatPower,
      slotIndex,
      isLeader,
    };
  };

  const membersBySquadId = new Map<string, MemberView[]>();
  const assignedUserIds = new Set<string>();

  for (const assignment of assignmentRows) {
    assignedUserIds.add(assignment.discordUserId);
    const list = membersBySquadId.get(assignment.squadId) ?? [];
    list.push(buildMemberView(assignment.discordUserId, assignment.slotIndex, assignment.isLeader));
    membersBySquadId.set(assignment.squadId, list);
  }

  const orderedSquads = [...squadRows].sort((a, b) => a.squadIndex - b.squadIndex);
  const squads: SquadView[] = orderedSquads.map((sq) => {
    const members = [...(membersBySquadId.get(sq.id) ?? [])].sort(
      (a, b) => (a.slotIndex ?? 0) - (b.slotIndex ?? 0),
    );
    return {
      squadIndex: sq.squadIndex,
      name: sq.name,
      laneRole: sq.laneRole,
      maxSlots: sq.maxSlots,
      members,
    };
  });

  const reserves: MemberView[] = confirmedSignups
    .filter((s) => !assignedUserIds.has(s.discordUserId))
    .map((s) => buildMemberView(s.discordUserId))
    .sort((a, b) => b.combatPower - a.combatPower);

  return {
    event,
    squads,
    reserves,
  };
}

function formatLaneBadge(laneRole: string | null | undefined): string {
  if (!laneRole) {
    return '';
  }
  const normalized = laneRole.trim().toUpperCase();
  const iconMap: Record<string, string> = {
    OFFENSE: '⚔️ OFFENSE',
    DEFENSE: '🛡️ DEFENSE',
    FLANK: '🗡️ FLANK',
    TOWER: '🗼 TOWER',
  };
  return ` [${iconMap[normalized] ?? normalized}]`;
}

function formatTeamMemberLine(member: MemberView, fallbackSlot: number): string {
  const slot = member.slotIndex ?? fallbackSlot;
  const leaderIcon = member.isLeader ? '👑 ' : '';
  const emoji = member.classEmoji?.trim() || '❔';
  const displayName = member.ign?.trim()
    ? `**${truncateText(member.ign.trim(), 36)}**`
    : `<@${member.discordUserId}>`;
  const cpSuffix =
    member.combatPower > 0 ? ` • \`${member.combatPower.toLocaleString('en-US')}\`` : '';
  return `${slot}. ${leaderIcon}${emoji} ${displayName}${cpSuffix}`;
}

function buildTeamEmbedFields(
  squads: readonly SquadView[],
  reserves: readonly MemberView[],
): Array<{ name: string; value: string; inline: boolean }> {
  const fields: Array<{ name: string; value: string; inline: boolean }> = [];
  const orderedSquads = [...squads].sort((a, b) => a.squadIndex - b.squadIndex);

  for (const sq of orderedSquads) {
    const squadLabel = sq.name?.trim() || `Tổ Đội ${sq.squadIndex}`;
    const laneBadge = formatLaneBadge(sq.laneRole);
    const totalPower = sq.members.reduce((sum, m) => sum + Math.max(0, m.combatPower), 0);
    const powerText = totalPower > 0 ? ` • CL: ${totalPower.toLocaleString('en-US')}` : '';
    const baseName = `${squadLabel}${laneBadge} (${sq.members.length}/${sq.maxSlots})${powerText}`;

    if (sq.members.length === 0) {
      fields.push({
        name: truncateText(baseName, 256),
        value: '*Chưa có thành viên*',
        inline: false,
      });
      continue;
    }

    const orderedMembers = [...sq.members].sort(
      (a, b) => (a.slotIndex ?? 0) - (b.slotIndex ?? 0),
    );
    const lines = orderedMembers.map((member, idx) => formatTeamMemberLine(member, idx + 1));
    const chunks = chunkEmbedLines(lines, MAX_FIELD_LINE_CHARS);

    chunks.forEach((chunk, chunkIdx) => {
      const fieldTitle =
        chunks.length === 1 ? baseName : `${baseName} — Phần ${chunkIdx + 1}/${chunks.length}`;
      fields.push({
        name: truncateText(fieldTitle, 256),
        value: chunk,
        inline: false,
      });
    });
  }

  if (reserves.length > 0) {
    const reserveLines = reserves.map((member, idx) => formatTeamMemberLine(member, idx + 1));
    const chunks = chunkEmbedLines(reserveLines, MAX_FIELD_LINE_CHARS);
    chunks.forEach((chunk, chunkIdx) => {
      const baseTitle = `🪑 Dự bị / Chờ xếp tổ (${reserves.length})`;
      fields.push({
        name: truncateText(
          chunks.length === 1 ? baseTitle : `${baseTitle} — Phần ${chunkIdx + 1}/${chunks.length}`,
          256,
        ),
        value: chunk,
        inline: false,
      });
    });
  }

  return fields;
}

/**
 * Render squads and reserves into paginated Discord Embeds strictly respecting
 * Discord's 1,024-char field cap and 6,000-char per-Embed limit.
 */
export function renderTeamRosterEmbeds(
  eventTitle: string,
  squads: SquadView[],
  reserves: MemberView[],
): EmbedBuilder[] {
  const baseTitle = truncateText(`⚔️ Đội Hình Bang Chiến — ${eventTitle}`, 230);
  const totalAssigned = squads.reduce((sum, sq) => sum + sq.members.length, 0);
  const totalCapacity = squads.reduce((sum, sq) => sum + sq.maxSlots, 0);
  const totalPower = squads.reduce(
    (sum, sq) => sum + sq.members.reduce((s2, m) => s2 + Math.max(0, m.combatPower), 0),
    0,
  );

  const summaryParts = [
    `👥 **Chính thức:** **${totalAssigned}/${totalCapacity}** (${squads.length} tổ đội)`,
    `🪑 **Dự bị:** **${reserves.length}**`,
  ];
  if (totalPower > 0) {
    summaryParts.push(`⚔️ **Tổng Công lực:** **${totalPower.toLocaleString('en-US')}**`);
  }
  const description = truncateText(
    `${summaryParts.join(' • ')}\n👑 Đội trưởng • Dùng \`/team move\` để điều chỉnh vị trí.`,
    3500,
  );

  const fields = buildTeamEmbedFields(squads, reserves);
  const footerPlaceholder = 'Bổng Ngoo (Tố Vấn) • Đội hình Bang Chiến • Trang 99/99';
  const headerOverhead = baseTitle.length + description.length + footerPlaceholder.length + 780;
  const maxEmbedBudget = Math.max(headerOverhead + 1100, 5200);

  const buckets = groupFieldsIntoEmbedBuckets(fields, {
    maxEmbedChars: maxEmbedBudget,
    maxFieldsPerEmbed: 16,
    overheadChars: headerOverhead,
  });

  const resolvedBuckets = buckets.length > 0 ? buckets : [[]];

  const buildEmbedForBucket = (
    bucketFields: Array<{ name: string; value: string; inline: boolean }>,
    pageIdx: number,
    totalPages: number,
  ): EmbedBuilder => {
    const embed = new EmbedBuilder().setColor(BONG_NGOO_ACCENT_COLOR);
    if (pageIdx === 0) {
      embed.setTitle(baseTitle).setDescription(description);
    } else {
      embed.setTitle(truncateText(`${baseTitle} (Trang ${pageIdx + 1}/${totalPages})`, 256));
    }

    if (bucketFields.length > 0) {
      embed.addFields(bucketFields);
    }

    const pageSuffix = totalPages > 1 ? ` • Trang ${pageIdx + 1}/${totalPages}` : '';
    embed.setFooter({ text: `Bổng Ngoo (Tố Vấn) • Đội hình Bang Chiến${pageSuffix}` });
    return embed;
  };

  const finalBuckets: Array<Array<{ name: string; value: string; inline: boolean }>> = [];
  for (let i = 0; i < resolvedBuckets.length; i++) {
    let remaining = [...resolvedBuckets[i]!];
    while (remaining.length > 0 || (i === 0 && finalBuckets.length === 0)) {
      const candidateBucket = [...remaining];
      let probe = buildEmbedForBucket(candidateBucket, finalBuckets.length, resolvedBuckets.length + 1);
      if (JSON.stringify(probe.toJSON()).length <= MAX_EMBED_JSON_CHARS || candidateBucket.length <= 1) {
        finalBuckets.push(candidateBucket);
        break;
      }

      const fitBucket: Array<{ name: string; value: string; inline: boolean }> = [];
      for (const field of remaining) {
        const nextFit = [...fitBucket, field];
        probe = buildEmbedForBucket(nextFit, finalBuckets.length, resolvedBuckets.length + 1);
        if (fitBucket.length > 0 && JSON.stringify(probe.toJSON()).length > MAX_EMBED_JSON_CHARS) {
          break;
        }
        fitBucket.push(field);
      }
      finalBuckets.push(fitBucket);
      remaining = remaining.slice(fitBucket.length);
    }
  }

  return finalBuckets.map((bucket, idx) => buildEmbedForBucket(bucket, idx, finalBuckets.length));
}
