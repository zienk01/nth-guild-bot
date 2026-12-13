import { and, asc, eq } from 'drizzle-orm';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type Client,
} from 'discord.js';
import {
  events,
  eventSignups,
  gameClasses,
  memberProfiles,
  type AppDatabase,
  type EventRow,
  type EventSignupRow,
  type GameClassRow,
  type MemberProfileRow,
} from '@nth/db';
import {
  chunkEmbedLines,
  groupFieldsIntoEmbedBuckets,
  type EventType,
  type MatchResult,
  type SignupStatus,
} from '@nth/shared';
import { BONG_NGOO_ACCENT_COLOR } from '../commands/helpers.js';

export type EventRecord = EventRow;
export type SignupRecord = EventSignupRow;
type DbExecutor = AppDatabase | Parameters<Parameters<AppDatabase['transaction']>[0]>[0];

export interface EventRosterMember {
  discordUserId: string;
  status: SignupStatus;
  classId: string | null;
  classCode: string | null;
  classNameVi: string | null;
  classEmoji: string;
  ign: string | null;
  combatPower: number;
  note: string | null;
  signedAt: Date;
}

export interface EventRosterSnapshot {
  event: EventRecord;
  signups: EventRosterMember[];
  classes: GameClassRow[];
}

export interface CreateGuildEventInput {
  guildId: string;
  eventType: EventType;
  title: string;
  description?: string | null;
  opponentName?: string | null;
  startAt: Date;
  maxPlayers?: number;
  partySize?: number;
  channelId?: string | null;
  messageId?: string | null;
  voiceChannelIds?: string[];
  voiceCategoryId?: string | null;
  recurrenceCron?: string | null;
  remindBeforeMins?: number;
  discordScheduledEventId?: string | null;
  createdBy: string;
}

export interface UpsertEventSignupInput {
  eventId: string;
  guildId: string;
  userId: string;
  classId: string | null;
  status: SignupStatus;
  note?: string | null;
}

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const VIETNAM_YEAR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
});
const VIETNAM_DATE_REGEX = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s+(\d{1,2}):(\d{2})$/;

const MAX_EMBED_JSON_CHARS = 5950;
const MAX_FIELD_LINE_CHARS = 900;
const MAX_MESSAGE_EMBED_TEXT_CHARS = 5850;
export const MAX_DISCORD_ALLOWED_MENTION_USERS = 100;

/**
 * Extract unique Discord user IDs referenced via `<@userId>` in a message body.
 */
export function extractMentionedUserIds(content: string): string[] {
  const ids = new Set<string>();
  for (const match of content.matchAll(/<@([a-zA-Z0-9_-]+)>/g)) {
    if (match[1]) {
      ids.add(match[1]);
    }
  }
  return [...ids];
}

/**
 * Pack reminder mention sections into Discord-safe message chunks (`<= 2000` chars and `<= 100` mentions).
 */
export function packReminderSections(
  header: string,
  sections: ReadonlyArray<{ heading: string; mentions: readonly string[] }>,
  maxLen = 1900,
  maxMentions = MAX_DISCORD_ALLOWED_MENTION_USERS,
): string[] {
  const nonEmpty = sections.filter((s) => s.mentions.length > 0);
  if (nonEmpty.length === 0) {
    return [header];
  }

  const messages: string[] = [];
  let current = header;
  let currentMentions = 0;

  const pushCurrent = () => {
    if (current.trim().length > 0) {
      messages.push(current);
      current = '';
      currentMentions = 0;
    }
  };

  for (const section of nonEmpty) {
    const prefix = current.length > 0 ? `\n${section.heading}\n` : `${section.heading}\n`;
    if (
      currentMentions >= maxMentions ||
      current.length + prefix.length + section.mentions[0]!.length > maxLen
    ) {
      pushCurrent();
      current = `${section.heading}\n`;
    } else {
      current += prefix;
    }

    for (const mention of section.mentions) {
      const sep = current.endsWith('\n') || current.length === 0 ? '' : ' ';
      const candidate = `${current}${sep}${mention}`;
      if (currentMentions < maxMentions && candidate.length <= maxLen) {
        current = candidate;
        currentMentions += 1;
      } else {
        pushCurrent();
        current = mention;
        currentMentions = 1;
      }
    }
  }

  pushCurrent();
  return messages;
}

const DEFAULT_MAX_PLAYERS_BY_TYPE: Record<EventType, number> = {
  BANG_CHIEN_60: 60,
  BANG_CHIEN_30: 30,
  SCRIM: 30,
  RAID_6: 6,
  CUSTOM: 60,
};

const EVENT_TYPE_LABELS: Record<EventType, string> = {
  BANG_CHIEN_60: 'Bang Chiến 60v60',
  BANG_CHIEN_30: 'Bang Chiến 30v30',
  SCRIM: 'Scrim / Giao hữu',
  RAID_6: 'Phó bản 6 người',
  CUSTOM: 'Sự kiện Bang hội',
};

const MATCH_RESULT_LABELS: Record<MatchResult | 'PENDING', string> = {
  PENDING: 'Chưa đấu',
  WIN: '🏆 Thắng',
  LOSS: '💀 Thua',
  DRAW: '🤝 Hòa',
};

function getCurrentVietnamYear(now: Date = new Date()): number {
  const raw = VIETNAM_YEAR_FORMATTER.formatToParts(now).find((p) => p.type === 'year')?.value;
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : now.getUTCFullYear();
}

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
 * Return the default roster capacity for a given Nghịch Thủy Hàn event type.
 */
export function getDefaultMaxPlayers(eventType: EventType): number {
  return DEFAULT_MAX_PLAYERS_BY_TYPE[eventType];
}

/**
 * Return the Vietnamese display label for an event type.
 */
export function getEventTypeLabel(eventType: EventType): string {
  return EVENT_TYPE_LABELS[eventType];
}

/**
 * Return the Vietnamese display label for a match result.
 */
export function getMatchResultLabel(result: MatchResult | 'PENDING'): string {
  return MATCH_RESULT_LABELS[result];
}

/**
 * Build a direct Discord message link.
 */
export function formatDiscordMessageLink(
  guildId: string,
  channelId: string,
  messageId: string,
): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

/**
 * Parse a Vietnam (`UTC+7`, `Asia/Ho_Chi_Minh`) date-time string in `DD/MM HH:mm` or
 * `DD/MM/YYYY HH:mm` format into a UTC `Date`, rejecting invalid formats or impossible dates.
 */
export function parseVietnamDateTime(input: string, referenceYear?: number): Date {
  const trimmed = input.trim();
  const match = trimmed.match(VIETNAM_DATE_REGEX);
  if (!match) {
    throw new Error(
      `Định dạng thời gian không hợp lệ: "${input}". Vui lòng nhập theo mẫu DD/MM HH:mm hoặc DD/MM/YYYY HH:mm (giờ Việt Nam UTC+7, vd: 20/12 20:00).`,
    );
  }

  const day = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const year = match[3] ? Number.parseInt(match[3], 10) : (referenceYear ?? getCurrentVietnamYear());
  const hour = Number.parseInt(match[4]!, 10);
  const minute = Number.parseInt(match[5]!, 10);

  if (
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    throw new Error(
      `Ngày hoặc giờ không hợp lệ: "${input}". Kiểm tra lại ngày/tháng và giờ (00:00 - 23:59).`,
    );
  }

  const wallClockUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const check = new Date(wallClockUtcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute
  ) {
    throw new Error(`Ngày "${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}" không tồn tại trên lịch.`);
  }

  return new Date(wallClockUtcMs - VIETNAM_OFFSET_MS);
}

/**
 * Build the canonical 1-row, 5-button signup action bar for an event roster message.
 */
export function buildSignupActionRow(
  eventId: string,
  locked: boolean,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`evt:join:${eventId}`)
      .setLabel('Tham gia')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success)
      .setDisabled(locked),
    new ButtonBuilder()
      .setCustomId(`evt:class:${eventId}`)
      .setLabel('Đổi phái')
      .setEmoji('🔄')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(locked),
    new ButtonBuilder()
      .setCustomId(`evt:bench:${eventId}`)
      .setLabel('Dự bị')
      .setEmoji('🪑')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(locked),
    new ButtonBuilder()
      .setCustomId(`evt:late:${eventId}`)
      .setLabel('Vào trễ')
      .setEmoji('⏰')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(locked),
    new ButtonBuilder()
      .setCustomId(`evt:absent:${eventId}`)
      .setLabel('Xin vắng')
      .setEmoji('❌')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(locked),
  );
}

function resolveEventEmbedColor(event: EventRecord): number {
  if (event.status === 'LOCKED') return 0xf59e0b;
  if (event.status === 'CANCELLED') return 0x6b7280;
  if (event.status === 'COMPLETED') {
    if (event.matchResult === 'WIN') return 0x22c55e;
    if (event.matchResult === 'LOSS') return 0xef4444;
    return 0x64748b;
  }
  return BONG_NGOO_ACCENT_COLOR;
}

function formatEventStatusBadge(event: EventRecord): string {
  switch (event.status) {
    case 'LOCKED':
      return '🔒 [ĐÃ KHÓA SỔ]';
    case 'COMPLETED':
      return '🏁 [HOÀN TẤT]';
    case 'CANCELLED':
      return '🚫 [ĐÃ HỦY]';
    default:
      return '🟢';
  }
}

function buildClassBreakdownText(
  confirmed: readonly EventRosterMember[],
  classes: readonly GameClassRow[],
): string {
  if (confirmed.length === 0) {
    return '*Chưa có thành viên xác nhận*';
  }

  const countsByClassId = new Map<string, number>();
  let unknownCount = 0;

  for (const member of confirmed) {
    if (!member.classId) {
      unknownCount += 1;
      continue;
    }
    countsByClassId.set(member.classId, (countsByClassId.get(member.classId) ?? 0) + 1);
  }

  const parts: string[] = [];
  const seenIds = new Set<string>();

  for (const cls of classes) {
    const count = countsByClassId.get(cls.id) ?? 0;
    if (count > 0) {
      parts.push(`${cls.emojiMarkup} ${cls.nameVi}: **${count}**`);
      seenIds.add(cls.id);
    }
  }

  for (const member of confirmed) {
    if (member.classId && !seenIds.has(member.classId)) {
      const count = countsByClassId.get(member.classId) ?? 0;
      if (count > 0) {
        parts.push(`${member.classEmoji} ${member.classNameVi ?? member.classCode ?? 'Khác'}: **${count}**`);
        seenIds.add(member.classId);
      }
    }
  }

  if (unknownCount > 0) {
    parts.push(`❔ Chưa chọn phái: **${unknownCount}**`);
  }

  return truncateText(parts.join(' • '), 900);
}

function formatMemberLine(index: number, member: EventRosterMember, includeNote: boolean): string {
  const displayName = member.ign ? `**${truncateText(member.ign, 36)}**` : `<@${member.discordUserId}>`;
  const cpSuffix =
    member.combatPower > 0 ? ` • \`${member.combatPower.toLocaleString('en-US')}\`` : '';
  const noteSuffix =
    includeNote && member.note ? ` — *${truncateText(member.note.replace(/\s+/g, ' '), 90)}*` : '';
  return `${index + 1}. ${member.classEmoji} ${displayName}${cpSuffix}${noteSuffix}`;
}

function buildSectionFields(
  title: string,
  members: readonly EventRosterMember[],
  includeNote: boolean,
  emptyText?: string,
): Array<{ name: string; value: string; inline: boolean }> {
  if (members.length === 0) {
    return emptyText ? [{ name: title, value: emptyText, inline: false }] : [];
  }

  const lines = members.map((member, idx) => formatMemberLine(idx, member, includeNote));
  const chunks = chunkEmbedLines(lines, MAX_FIELD_LINE_CHARS);

  return chunks.map((chunk, idx) => ({
    name: truncateText(
      chunks.length === 1 ? title : `${title} — Phần ${idx + 1}/${chunks.length}`,
      256,
    ),
    value: chunk,
    inline: false,
  }));
}

function computeDiscordEmbedTextLength(embed: EmbedBuilder): number {
  const json = embed.toJSON();
  let total = (json.title?.length ?? 0) + (json.description?.length ?? 0) + (json.footer?.text.length ?? 0);
  if (json.author?.name) total += json.author.name.length;
  for (const field of json.fields ?? []) {
    total += field.name.length + field.value.length;
  }
  return total;
}

/**
 * Render an event and its signups into one or more paginated Discord Embeds strictly respecting
 * Discord's 1,024-char field cap and 6,000-char per-Embed cap.
 */
export function renderEventRosterEmbeds(snapshot: EventRosterSnapshot): EmbedBuilder[] {
  const { event, classes } = snapshot;
  const sortedSignups = [...snapshot.signups].sort(
    (a, b) => a.signedAt.getTime() - b.signedAt.getTime(),
  );

  const confirmed = sortedSignups.filter((s) => s.status === 'CONFIRMED');
  const bench = sortedSignups.filter((s) => s.status === 'BENCH');
  const late = sortedSignups.filter((s) => s.status === 'TENTATIVE');
  const absent = sortedSignups.filter((s) => s.status === 'ABSENT');

  const unix = Math.floor(event.startAt.getTime() / 1000);
  const shortId = event.id.slice(0, 8);
  const baseTitle = truncateText(`${formatEventStatusBadge(event)} ${event.title}`, 230);

  const descriptionLines: string[] = [
    `📌 **Loại:** ${getEventTypeLabel(event.eventType)}`,
    `⏰ **Thời gian:** <t:${unix}:F> (<t:${unix}:R>)`,
  ];

  if (event.opponentName) {
    descriptionLines.push(`⚔️ **Đối thủ:** **${truncateText(event.opponentName, 80)}**`);
  }

  if (event.matchResult !== 'PENDING') {
    descriptionLines.push(`🏆 **Kết quả:** **${getMatchResultLabel(event.matchResult)}**`);
  }

  const overSignupNote =
    confirmed.length > event.maxPlayers
      ? ` *(+${confirmed.length - event.maxPlayers} vượt khung)*`
      : '';
  const extraCounts: string[] = [];
  if (bench.length > 0) extraCounts.push(`Dự bị: **${bench.length}**`);
  if (late.length > 0) extraCounts.push(`Vào trễ: **${late.length}**`);
  if (absent.length > 0) extraCounts.push(`Xin vắng: **${absent.length}**`);
  const extraSummary = extraCounts.length > 0 ? ` • ${extraCounts.join(' • ')}` : '';

  descriptionLines.push(
    `👥 **Chính thức:** **${confirmed.length}/${event.maxPlayers}**${overSignupNote}${extraSummary}`,
  );
  descriptionLines.push(`📊 **Lưu phái:** ${buildClassBreakdownText(confirmed, classes)}`);

  if (event.description) {
    descriptionLines.push(`📝 ${truncateText(event.description, 350)}`);
  }

  const description = truncateText(descriptionLines.join('\n'), 3500);
  const footerPlaceholder = `Bổng Ngoo (Tố Vấn) • ID: ${shortId} • Trang 99/99`;

  const fields = [
    ...buildSectionFields(
      `✅ Chính thức (${confirmed.length}/${event.maxPlayers})`,
      confirmed,
      false,
      '*Chưa có thành viên điểm danh.*',
    ),
    ...buildSectionFields(`🪑 Dự bị (${bench.length})`, bench, true),
    ...buildSectionFields(`⏰ Vào trễ (${late.length})`, late, true),
    ...buildSectionFields(`❌ Xin vắng (${absent.length})`, absent, true),
  ];

  // Reserve JSON wrapper overhead (~45 chars/field * up to 16 fields) + header + timestamp so JSON.stringify stays < 6000.
  const headerOverhead = baseTitle.length + description.length + footerPlaceholder.length + 780;
  const maxEmbedBudget = Math.max(headerOverhead + 1100, 5250);
  const buckets = groupFieldsIntoEmbedBuckets(fields, {
    maxEmbedChars: maxEmbedBudget,
    maxFieldsPerEmbed: 16,
    overheadChars: headerOverhead,
  });

  const resolvedBuckets = buckets.length > 0 ? buckets : [[]];
  const color = resolveEventEmbedColor(event);

  const buildEmbedForBucket = (
    bucketFields: Array<{ name: string; value: string; inline: boolean }>,
    pageIdx: number,
    totalPages: number,
  ): EmbedBuilder => {
    const embed = new EmbedBuilder().setColor(color);
    if (pageIdx === 0) {
      embed.setTitle(baseTitle).setDescription(description).setTimestamp(event.startAt);
    } else {
      embed.setTitle(truncateText(`${baseTitle} (Trang ${pageIdx + 1}/${totalPages})`, 256));
    }

    if (bucketFields.length > 0) {
      embed.addFields(bucketFields);
    }

    const pageSuffix = totalPages > 1 ? ` • Trang ${pageIdx + 1}/${totalPages}` : '';
    embed.setFooter({ text: `Bổng Ngoo (Tố Vấn) • ID: ${shortId}${pageSuffix}` });
    return embed;
  };

  // Guarantee every resulting Embed strictly has JSON length < 5950 by splitting any oversized bucket if ever needed.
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

async function runSingleRowQuery<T>(query: Promise<T[]> & { limit?: (n: number) => Promise<T[]> }): Promise<T | null> {
  const rows = typeof query.limit === 'function' ? await query.limit(1) : await query;
  return rows[0] ?? null;
}

/**
 * Fetch an event row by primary UUID.
 */
export async function fetchEventById(
  db: AppDatabase,
  eventId: string,
): Promise<EventRecord | null> {
  return runSingleRowQuery(db.select().from(events).where(eq(events.id, eventId)));
}

/**
 * Resolve a guild event by full UUID, short UUID prefix, or case-insensitive title match.
 */
export async function resolveGuildEvent(
  db: AppDatabase,
  guildId: string,
  rawQuery: string,
): Promise<EventRecord | null> {
  const query = rawQuery.trim();
  if (!query) {
    return null;
  }

  const allGuildEvents = await db
    .select()
    .from(events)
    .where(eq(events.guildId, guildId));

  const lower = query.toLowerCase();
  return (
    allGuildEvents.find((evt) => evt.id.toLowerCase() === lower) ??
    allGuildEvents.find((evt) => evt.id.toLowerCase().startsWith(lower)) ??
    allGuildEvents.find((evt) => evt.title.trim().toLowerCase() === lower) ??
    allGuildEvents.find((evt) => evt.title.toLowerCase().includes(lower)) ??
    null
  );
}

/**
 * Fetch a member's guild profile if registered.
 */
export async function fetchMemberProfile(
  db: AppDatabase,
  guildId: string,
  userId: string,
): Promise<MemberProfileRow | null> {
  return runSingleRowQuery(
    db
      .select()
      .from(memberProfiles)
      .where(and(eq(memberProfiles.guildId, guildId), eq(memberProfiles.discordUserId, userId))),
  );
}

/**
 * Fetch a member's existing signup for a specific event.
 */
export async function fetchEventSignupForUser(
  db: AppDatabase,
  eventId: string,
  userId: string,
): Promise<SignupRecord | null> {
  return runSingleRowQuery(
    db
      .select()
      .from(eventSignups)
      .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.discordUserId, userId))),
  );
}

/**
 * Insert a new guild event record with type-appropriate capacity defaults.
 */
export async function createGuildEvent(
  db: DbExecutor,
  input: CreateGuildEventInput,
): Promise<EventRecord> {
  const maxPlayers = input.maxPlayers ?? getDefaultMaxPlayers(input.eventType);
  const partySize = input.partySize ?? 6;
  const remindBeforeMins = input.remindBeforeMins ?? 60;

  const inserted = await db
    .insert(events)
    .values({
      guildId: input.guildId,
      eventType: input.eventType,
      title: input.title.trim(),
      description: input.description?.trim() || null,
      opponentName: input.opponentName?.trim() || null,
      startAt: input.startAt,
      maxPlayers,
      partySize,
      channelId: input.channelId ?? null,
      messageId: input.messageId ?? null,
      voiceChannelIds: input.voiceChannelIds ?? [],
      voiceCategoryId: input.voiceCategoryId ?? null,
      recurrenceCron: input.recurrenceCron?.trim() || null,
      remindBeforeMins,
      discordScheduledEventId: input.discordScheduledEventId ?? null,
      status: 'OPEN',
      createdBy: input.createdBy,
    })
    .returning();

  const row = inserted[0];
  if (!row) {
    throw new Error('Failed to create guild event row');
  }
  return row;
}

/**
 * Upsert a member's event signup, snapshotting combat power and preserving fallback class info.
 */
export async function upsertEventSignup(
  db: AppDatabase,
  input: UpsertEventSignupInput,
): Promise<SignupRecord> {
  const [profile, existing] = await Promise.all([
    fetchMemberProfile(db, input.guildId, input.userId),
    fetchEventSignupForUser(db, input.eventId, input.userId),
  ]);

  const resolvedClassId = input.classId ?? existing?.classId ?? profile?.primaryClassId ?? null;
  const combatPowerSnapshot = profile?.combatPower ?? existing?.combatPowerSnapshot ?? 0;
  const resolvedNote = input.note === undefined ? null : input.note;
  const now = new Date();

  const upserted = await db
    .insert(eventSignups)
    .values({
      eventId: input.eventId,
      discordUserId: input.userId,
      classId: resolvedClassId,
      status: input.status,
      note: resolvedNote,
      combatPowerSnapshot,
      signedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [eventSignups.eventId, eventSignups.discordUserId],
      set: {
        classId: resolvedClassId,
        status: input.status,
        note: resolvedNote,
        combatPowerSnapshot,
        updatedAt: now,
      },
    })
    .returning();

  const row = upserted[0];
  if (!row) {
    throw new Error('Failed to upsert event signup row');
  }
  return row;
}

/**
 * Load an event together with its signups, guild classes, and member IGN/power metadata.
 */
export async function loadEventRosterSnapshot(
  db: AppDatabase,
  eventId: string,
): Promise<EventRosterSnapshot | null> {
  const event = await fetchEventById(db, eventId);
  if (!event) {
    return null;
  }

  const signupsQuery = db
    .select()
    .from(eventSignups)
    .where(eq(eventSignups.eventId, eventId));
  const signupRows =
    typeof (signupsQuery as { orderBy?: unknown }).orderBy === 'function'
      ? await signupsQuery.orderBy(asc(eventSignups.signedAt))
      : await signupsQuery;

  const classesQuery = db
    .select()
    .from(gameClasses)
    .where(eq(gameClasses.guildId, event.guildId));
  const classRows =
    typeof (classesQuery as { orderBy?: unknown }).orderBy === 'function'
      ? await classesQuery.orderBy(asc(gameClasses.sortOrder), asc(gameClasses.nameVi))
      : await classesQuery;

  const profileRows = await db
    .select()
    .from(memberProfiles)
    .where(eq(memberProfiles.guildId, event.guildId));

  const classById = new Map(classRows.map((c) => [c.id, c]));
  const profileByUserId = new Map(profileRows.map((p) => [p.discordUserId, p]));

  const signups: EventRosterMember[] = signupRows.map((row) => {
    const cls = row.classId ? classById.get(row.classId) : undefined;
    const profile = profileByUserId.get(row.discordUserId);
    const combatPower =
      row.combatPowerSnapshot > 0 ? row.combatPowerSnapshot : (profile?.combatPower ?? 0);

    return {
      discordUserId: row.discordUserId,
      status: row.status,
      classId: row.classId,
      classCode: cls?.code ?? null,
      classNameVi: cls?.nameVi ?? null,
      classEmoji: cls?.emojiMarkup ?? '❔',
      ign: profile?.ign ?? null,
      combatPower,
      note: row.note,
      signedAt: row.signedAt,
    };
  });

  return {
    event,
    signups,
    classes: classRows.filter((c) => c.isActive),
  };
}

function fitEmbedsForSingleMessage(embeds: EmbedBuilder[]): EmbedBuilder[] {
  const selected: EmbedBuilder[] = [];
  let runningTextChars = 0;

  for (const embed of embeds.slice(0, 10)) {
    const len = computeDiscordEmbedTextLength(embed);
    if (selected.length > 0 && runningTextChars + len > MAX_MESSAGE_EMBED_TEXT_CHARS) {
      const last = selected[selected.length - 1]!;
      const existingFooter = last.toJSON().footer?.text ?? '';
      last.setFooter({
        text: truncateText(
          `${existingFooter} • Danh sách quá dài, xem đầy đủ trên Google Sheet`,
          2048,
        ),
      });
      break;
    }
    selected.push(embed);
    runningTextChars += len;
  }

  return selected;
}

/**
 * Re-render an event's Discord roster Embed(s) and 5-button row onto its posted message.
 */
export async function refreshEventMessage(
  client: Pick<Client, 'channels'>,
  db: AppDatabase,
  eventId: string,
): Promise<void> {
  const snapshot = await loadEventRosterSnapshot(db, eventId);
  if (!snapshot || !snapshot.event.channelId || !snapshot.event.messageId) {
    return;
  }

  const channel = await client.channels.fetch(snapshot.event.channelId);
  if (!channel || !channel.isTextBased() || !('messages' in channel)) {
    return;
  }

  const message = await channel.messages.fetch(snapshot.event.messageId);
  const embeds = fitEmbedsForSingleMessage(renderEventRosterEmbeds(snapshot));
  const row = buildSignupActionRow(snapshot.event.id, snapshot.event.status !== 'OPEN');

  await message.edit({
    embeds,
    components: [row],
  });
}
