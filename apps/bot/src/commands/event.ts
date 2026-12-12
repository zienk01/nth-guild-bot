import { and, asc, eq, or } from 'drizzle-orm';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { events, eventSignups } from '@nth/db';
import {
  chunkEmbedLines,
  type EventType,
  type MatchResult,
} from '@nth/shared';
import { checkInteractionTier, replyRbacDenied } from '../events/interactionCreate.js';
import {
  collectEventVoiceMembers,
  executeVoiceCheckin,
} from '../services/points.service.js';
import {
  buildSignupActionRow,
  createGuildEvent,
  formatDiscordMessageLink,
  getDefaultMaxPlayers,
  getEventTypeLabel,
  getMatchResultLabel,
  parseVietnamDateTime,
  refreshEventMessage,
  renderEventRosterEmbeds,
  resolveGuildEvent,
  type EventRecord,
} from '../services/roster.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR, fetchGuildClasses, fetchGuildRow } from './helpers.js';

interface SendableChannelLike {
  id: string;
  send: (payload: Record<string, unknown>) => Promise<{ id: string; channelId?: string }>;
}

function asSendableChannel(channel: unknown): SendableChannelLike | null {
  if (!channel || typeof channel !== 'object') {
    return null;
  }
  const maybe = channel as { id?: unknown; send?: unknown };
  if (typeof maybe.id === 'string' && typeof maybe.send === 'function') {
    return maybe as SendableChannelLike;
  }
  return null;
}

async function resolveTargetEventChannel(
  interaction: ChatInputCommandInteraction,
  preferredChannelId: string | null | undefined,
): Promise<SendableChannelLike | null> {
  if (preferredChannelId) {
    try {
      const fromGuild = await interaction.guild?.channels?.fetch?.(preferredChannelId);
      const sendableGuild = asSendableChannel(fromGuild);
      if (sendableGuild) {
        return sendableGuild;
      }
    } catch {
      // Fall through to client fetch or current channel
    }

    try {
      const fromClient = await interaction.client?.channels?.fetch?.(preferredChannelId);
      const sendableClient = asSendableChannel(fromClient);
      if (sendableClient) {
        return sendableClient;
      }
    } catch {
      // Fall through to current channel
    }
  }

  return asSendableChannel(interaction.channel);
}

function isValidCronInput(raw: string): boolean {
  const parts = raw.trim().split(/\s+/);
  return parts.length === 5 || parts.length === 6;
}

const MAX_DISCORD_ALLOWED_MENTION_USERS = 100;

function extractMentionedUserIds(content: string): string[] {
  const ids = new Set<string>();
  for (const match of content.matchAll(/<@([a-zA-Z0-9_-]+)>/g)) {
    if (match[1]) {
      ids.add(match[1]);
    }
  }
  return [...ids];
}

function packReminderSections(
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

async function handleEventCreate(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const eventType = interaction.options.getString('type', true) as EventType;
  const title = interaction.options.getString('title', true).trim();
  const rawStartTime = interaction.options.getString('start_time', true);
  const opponent = interaction.options.getString('opponent')?.trim() || null;
  const maxPlayersOpt = interaction.options.getInteger('max_players');
  const partySizeOpt = interaction.options.getInteger('party_size');
  const voiceChannel = interaction.options.getChannel('voice_channel');
  const voiceCategory = interaction.options.getChannel('voice_category');
  const recurrenceCron = interaction.options.getString('recurrence_cron')?.trim() || null;
  const remindBeforeMinsOpt = interaction.options.getInteger('remind_before_mins');
  const createDiscordEvent = interaction.options.getBoolean('create_discord_event') ?? false;

  if (title.length === 0 || title.length > 120) {
    await interaction.reply({
      content: '⚠️ Tiêu đề sự kiện phải từ 1 đến 120 ký tự.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  let startAt: Date;
  try {
    startAt = parseVietnamDateTime(rawStartTime);
  } catch (err) {
    await interaction.reply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (recurrenceCron && !isValidCronInput(recurrenceCron)) {
    await interaction.reply({
      content:
        '⚠️ Biểu thức `recurrence_cron` không hợp lệ. Vui lòng nhập 5 hoặc 6 trường cron (vd: `0 20 * * 6` cho 20:00 Thứ 7 hằng tuần).',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildRow = await fetchGuildRow(ctx.db, guildId);
  if (!guildRow) {
    await interaction.editReply({
      content: '⚠️ Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước nhé!',
    });
    return;
  }

  const targetChannel = await resolveTargetEventChannel(
    interaction,
    guildRow.defaultEventChannelId,
  );
  if (!targetChannel) {
    await interaction.editReply({
      content:
        '⚠️ Không tìm thấy kênh văn bản hợp lệ để đăng bảng điểm danh. Hãy gán `event_channel` trong `/setup init` hoặc chạy lệnh trong kênh cần đăng.',
    });
    return;
  }

  const maxPlayers = maxPlayersOpt ?? getDefaultMaxPlayers(eventType);
  const partySize = partySizeOpt ?? 6;
  const remindBeforeMins = remindBeforeMinsOpt ?? 60;
  const voiceChannelIds = voiceChannel ? [voiceChannel.id] : [];
  const voiceCategoryId = voiceCategory?.id ?? null;

  let discordScheduledEventId: string | null = null;
  let discordEventNote = '';
  if (createDiscordEvent && interaction.guild?.scheduledEvents?.create) {
    try {
      const createdNative = voiceChannel
        ? await interaction.guild.scheduledEvents.create({
            name: title.slice(0, 100),
            scheduledStartTime: startAt,
            privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
            entityType: GuildScheduledEventEntityType.Voice,
            channel: voiceChannel.id,
            description: opponent ? `Đối đầu: ${opponent}` : getEventTypeLabel(eventType),
          })
        : await interaction.guild.scheduledEvents.create({
            name: title.slice(0, 100),
            scheduledStartTime: startAt,
            scheduledEndTime: new Date(startAt.getTime() + 2 * 60 * 60 * 1000),
            privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
            entityType: GuildScheduledEventEntityType.External,
            entityMetadata: {
              location: opponent ? `Đấu với ${opponent}` : 'Bang Hội Nghịch Thủy Hàn',
            },
            description: getEventTypeLabel(eventType),
          });
      discordScheduledEventId = createdNative.id;
      discordEventNote = '\n📅 Đã tạo kèm **Discord Scheduled Event**.';
    } catch (err) {
      ctx.logger.warn(
        {
          correlationId: interaction.id,
          guildId,
          err: err instanceof Error ? err.message : String(err),
        },
        'Failed to create Discord Scheduled Event during /event create',
      );
      discordEventNote =
        '\n⚠️ Không thể tạo Discord Scheduled Event (kiểm tra quyền **Manage Events** của bot).';
    }
  }

  const event = await createGuildEvent(ctx.db, {
    guildId,
    eventType,
    title,
    opponentName: opponent,
    startAt,
    maxPlayers,
    partySize,
    channelId: targetChannel.id,
    voiceChannelIds,
    voiceCategoryId,
    recurrenceCron,
    remindBeforeMins,
    discordScheduledEventId,
    createdBy: interaction.user.id,
  });

  const activeClasses = await fetchGuildClasses(ctx.db, guildId, true);
  const embeds = renderEventRosterEmbeds({
    event,
    signups: [],
    classes: activeClasses,
  });
  const actionRow = buildSignupActionRow(event.id, false);

  let sentMsg: { id: string; channelId?: string };
  try {
    sentMsg = await targetChannel.send({
      embeds,
      components: [actionRow],
    });
  } catch (err) {
    await ctx.db
      .update(events)
      .set({ status: 'CANCELLED' })
      .where(eq(events.id, event.id));
    ctx.logger.error(
      {
        correlationId: interaction.id,
        guildId,
        eventId: event.id,
        channelId: targetChannel.id,
        err: err instanceof Error ? err.message : String(err),
      },
      'Failed to send event roster message to target channel',
    );
    await interaction.editReply({
      content: `❌ Không thể gửi bảng điểm danh vào kênh <#${targetChannel.id}>. Kiểm tra quyền gửi tin nhắn & nhúng liên kết (Send Messages / Embed Links) của bot.`,
    });
    return;
  }

  const savedChannelId = sentMsg.channelId ?? targetChannel.id;
  await ctx.db
    .update(events)
    .set({
      channelId: savedChannelId,
      messageId: sentMsg.id,
    })
    .where(eq(events.id, event.id));

  ctx.sheetsSync?.schedule(guildId, event.id);

  const link = formatDiscordMessageLink(guildId, savedChannelId, sentMsg.id);
  const unix = Math.floor(startAt.getTime() / 1000);
  await interaction.editReply({
    content: [
      `✅ Đã tạo sự kiện **${event.title}** (\`${event.id.slice(0, 8)}\`)!`,
      `⏰ Giờ đánh: <t:${unix}:F> (<t:${unix}:R>) • Khung: **${event.maxPlayers}** người (${event.partySize}/đội)`,
      `📍 Bảng điểm danh: [Mở tin nhắn trong #kênh](${link})${discordEventNote}`,
    ].join('\n'),
  });
}

async function handleEventList(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const query = ctx.db
    .select()
    .from(events)
    .where(
      and(
        eq(events.guildId, guildId),
        or(eq(events.status, 'OPEN'), eq(events.status, 'LOCKED')),
      ),
    );
  const rows: EventRecord[] =
    typeof (query as { orderBy?: unknown }).orderBy === 'function'
      ? await query.orderBy(asc(events.startAt))
      : await query;

  if (rows.length === 0) {
    await interaction.editReply({
      content: '📭 Hiện chưa có sự kiện Bang Chiến / Scrim nào đang mở.',
    });
    return;
  }

  const confirmedCounts = await Promise.all(
    rows.map(async (evt) => {
      const signups = await ctx.db
        .select()
        .from(eventSignups)
        .where(eq(eventSignups.eventId, evt.id));
      return signups.filter((s) => s.status === 'CONFIRMED').length;
    }),
  );

  const lines = rows.map((evt, idx) => {
    const unix = Math.floor(evt.startAt.getTime() / 1000);
    const statusLabel = evt.status === 'LOCKED' ? '🔒 Khóa sổ' : '🟢 Đang mở';
    const pinBadge = evt.pinnedToMainSheet ? ' 📌' : '';
    const opp = evt.opponentName ? ` vs **${evt.opponentName}**` : '';
    const msgLink =
      evt.channelId && evt.messageId
        ? ` • [Điểm danh](${formatDiscordMessageLink(guildId, evt.channelId, evt.messageId)})`
        : '';
    return `\`${evt.id.slice(0, 8)}\` • ${statusLabel}${pinBadge} • **${evt.title}**${opp} — **${confirmedCounts[idx]}/${evt.maxPlayers}** — <t:${unix}:F> (<t:${unix}:R>)${msgLink}`;
  });

  const chunks = chunkEmbedLines(lines, 950);
  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`📅 Lịch Bang Chiến & Sự Kiện Sắp Tới (${rows.length})`)
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Dùng mã 8 ký tự đầu để thao tác nhanh' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name: chunks.length === 1 ? 'Danh sách sự kiện' : `Danh sách sự kiện (${idx + 1}/${chunks.length})`,
      value: chunk,
      inline: false,
    });
  });

  await interaction.editReply({ embeds: [embed] });
}

async function handleEventLock(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEvent = interaction.options.getString('event', true);
  const unlock = interaction.options.getBoolean('unlock') ?? false;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const event = await resolveGuildEvent(ctx.db, guildId, rawEvent);
  if (!event) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy sự kiện khớp với \`${rawEvent}\`.`,
    });
    return;
  }

  if (event.status === 'COMPLETED' || event.status === 'CANCELLED') {
    await interaction.editReply({
      content: `⚠️ Sự kiện **${event.title}** đang ở trạng thái \`${event.status}\`, không thể khóa/mở lại điểm danh.`,
    });
    return;
  }

  const nextStatus = unlock ? 'OPEN' : 'LOCKED';
  await ctx.db
    .update(events)
    .set({ status: nextStatus })
    .where(and(eq(events.guildId, guildId), eq(events.id, event.id)));

  try {
    await refreshEventMessage(interaction.client, ctx.db, event.id);
  } catch (err) {
    ctx.logger.warn(
      {
        correlationId: interaction.id,
        guildId,
        eventId: event.id,
        err: err instanceof Error ? err.message : String(err),
      },
      'Failed to refresh Discord event message after lock toggle',
    );
  }

  ctx.sheetsSync?.schedule(guildId, event.id);

  await interaction.editReply({
    content: unlock
      ? `🔓 Đã **mở lại** sổ điểm danh cho trận **${event.title}** (\`${event.id.slice(0, 8)}\`).`
      : `🔒 Đã **khóa sổ** điểm danh cho trận **${event.title}** (\`${event.id.slice(0, 8)}\`). Toàn bộ 5 nút điểm danh đã được vô hiệu hóa.`,
  });
}

async function handleEventResult(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEvent = interaction.options.getString('event', true);
  const result = interaction.options.getString('result', true) as MatchResult;
  const opponentOpt = interaction.options.getString('opponent');

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const event = await resolveGuildEvent(ctx.db, guildId, rawEvent);
  if (!event) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy sự kiện khớp với \`${rawEvent}\`.`,
    });
    return;
  }

  const patch: Partial<typeof events.$inferInsert> = {
    matchResult: result,
    status: 'COMPLETED',
  };
  if (opponentOpt !== null) {
    patch.opponentName = opponentOpt.trim() || null;
  }

  await ctx.db
    .update(events)
    .set(patch)
    .where(and(eq(events.guildId, guildId), eq(events.id, event.id)));

  try {
    await refreshEventMessage(interaction.client, ctx.db, event.id);
  } catch (err) {
    ctx.logger.warn(
      {
        correlationId: interaction.id,
        guildId,
        eventId: event.id,
        err: err instanceof Error ? err.message : String(err),
      },
      'Failed to refresh Discord event message after setting match result',
    );
  }

  ctx.sheetsSync?.schedule(guildId, event.id);

  await interaction.editReply({
    content: `🏁 Đã chốt kết quả trận **${event.title}** (\`${event.id.slice(0, 8)}\`): **${getMatchResultLabel(result)}**${
      patch.opponentName !== undefined && patch.opponentName
        ? ` (Đối thủ: **${patch.opponentName}**)`
        : ''
    }.`,
  });
}

async function handleEventPinSheet(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEvent = interaction.options.getString('event', true);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const event = await resolveGuildEvent(ctx.db, guildId, rawEvent);
  if (!event) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy sự kiện khớp với \`${rawEvent}\`.`,
    });
    return;
  }

  await ctx.db.transaction(async (tx) => {
    await tx
      .update(events)
      .set({ pinnedToMainSheet: false })
      .where(eq(events.guildId, guildId));

    await tx
      .update(events)
      .set({ pinnedToMainSheet: true })
      .where(and(eq(events.guildId, guildId), eq(events.id, event.id)));
  });

  ctx.sheetsSync?.schedule(guildId, event.id);

  await interaction.editReply({
    content: `📌 Đã ghim trận **${event.title}** (\`${event.id.slice(0, 8)}\`) làm trận chính trên tab \`Doi_Hinh_Chinh\` của Google Sheets!`,
  });
}

async function handleEventRemind(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEvent = interaction.options.getString('event', true);
  const pingUnsigned = interaction.options.getBoolean('ping_unsigned') ?? false;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const [event, guildRow] = await Promise.all([
    resolveGuildEvent(ctx.db, guildId, rawEvent),
    fetchGuildRow(ctx.db, guildId),
  ]);

  if (!event) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy sự kiện khớp với \`${rawEvent}\`.`,
    });
    return;
  }

  const targetChannel = await resolveTargetEventChannel(
    interaction,
    event.channelId ?? guildRow?.defaultEventChannelId,
  );
  if (!targetChannel) {
    await interaction.editReply({
      content: '⚠️ Không tìm thấy kênh hợp lệ để gửi thông báo nhắc lịch.',
    });
    return;
  }

  const signups = await ctx.db
    .select()
    .from(eventSignups)
    .where(eq(eventSignups.eventId, event.id));

  const signedUpUserIds = signups
    .filter((s) => s.status !== 'ABSENT')
    .map((s) => s.discordUserId);
  const allRespondedIds = new Set(signups.map((s) => s.discordUserId));

  let unsignedUserIds: string[] = [];
  if (pingUnsigned && guildRow?.memberRoleId && interaction.guild?.members) {
    if (typeof interaction.guild.members.fetch === 'function') {
      await interaction.guild.members.fetch().catch(() => undefined);
    }
    const cache = interaction.guild.members.cache;
    if (cache) {
      for (const member of cache.values()) {
        if (member.user?.bot) continue;
        const hasMemberRole = member.roles?.cache?.has(guildRow.memberRoleId);
        if (hasMemberRole && !allRespondedIds.has(member.id)) {
          unsignedUserIds.push(member.id);
        }
      }
    }
  }

  const unix = Math.floor(event.startAt.getTime() / 1000);
  const msgLink =
    event.channelId && event.messageId
      ? `\n📍 Bảng điểm danh: ${formatDiscordMessageLink(guildId, event.channelId, event.messageId)}`
      : '';
  const voiceHint =
    event.voiceChannelIds.length > 0
      ? `\n🔊 Kênh Voice: ${event.voiceChannelIds.map((id) => `<#${id}>`).join(' ')}`
      : '';

  const headerLines = [
    `🔔 **NHẮC LỊCH: ${event.title}**`,
    `⏰ Bắt đầu: <t:${unix}:F> (<t:${unix}:R>)${voiceHint}${msgLink}`,
  ];

  const signedMentions = signedUpUserIds.map((id) => `<@${id}>`);
  const unsignedMentions = unsignedUserIds.map((id) => `<@${id}>`);
  const allowedUserSet = new Set([...signedUpUserIds, ...unsignedUserIds]);

  if (signedMentions.length === 0 && unsignedMentions.length === 0) {
    await targetChannel.send({
      content: `${headerLines.join('\n')}\n📣 Hiện chưa có thành viên nào điểm danh. Mọi người bấm nút đăng ký giúp bang nha!`,
      allowedMentions: { parse: [] },
    });
  } else {
    const messages = packReminderSections(headerLines.join('\n'), [
      {
        heading: `✅ **Anh em đã điểm danh (${signedMentions.length}):**`,
        mentions: signedMentions,
      },
      {
        heading: `⏳ **Thành viên chưa bấm điểm danh (${unsignedMentions.length}):**`,
        mentions: unsignedMentions,
      },
    ]);
    for (const content of messages) {
      const chunkUsers = extractMentionedUserIds(content).filter((id) => allowedUserSet.has(id));
      await targetChannel.send({
        content,
        allowedMentions: { parse: [], users: chunkUsers },
      });
    }
  }

  const missingRoleHint =
    pingUnsigned && !guildRow?.memberRoleId
      ? '\n💡 *Lưu ý: Bang chưa gán `member_role` trong `/setup init`, nên bot chưa lọc được danh sách thành viên chưa điểm danh.*'
      : '';

  await interaction.editReply({
    content: `🔔 Đã gửi nhắc lịch vào <#${targetChannel.id}> cho **${signedUpUserIds.length}** thành viên đã đăng ký${
      pingUnsigned ? ` và **${unsignedUserIds.length}** thành viên chưa điểm danh` : ''
    }.${missingRoleHint}`,
  });
}

async function handleEventCheckinVoice(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEventId = interaction.options.getString('event_id', true);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const event = await resolveGuildEvent(ctx.db, guildId, rawEventId);
  if (!event) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy sự kiện khớp với \`${rawEventId}\`.`,
    });
    return;
  }

  const memberVoice = interaction.member as { voice?: { channelId?: string | null } } | null;
  const fallbackChannelId =
    memberVoice?.voice?.channelId ??
    interaction.guild?.voiceStates?.cache?.get(interaction.user.id)?.channelId ??
    interaction.guild?.members?.cache?.get(interaction.user.id)?.voice?.channelId ??
    null;

  const voiceUserIds = collectEventVoiceMembers(
    interaction.guild ?? {},
    {
      voiceChannelIds: event.voiceChannelIds,
      voiceCategoryId: event.voiceCategoryId,
    },
    fallbackChannelId,
  );

  let result;
  try {
    result = await executeVoiceCheckin(ctx.db, {
      guildId,
      eventId: event.id,
      voiceUserIds,
      officerId: interaction.user.id,
    });
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  ctx.sheetsSync?.schedule(guildId, event.id);

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`🔊 Điểm Danh Voice — ${event.title}`)
    .setDescription(
      `Mã sự kiện: \`${event.id.slice(0, 8)}\` • Phát hiện **${voiceUserIds.size}** thành viên trong kênh Voice.`,
    )
    .addFields(
      { name: '✅ Đã cộng điểm mới', value: `**${result.awardedCount}**`, inline: true },
      { name: '🚶 Walk-in bổ sung', value: `**${result.walkInCount}**`, inline: true },
      { name: '⏭️ Bỏ qua trùng lặp', value: `**${result.skippedDuplicates}**`, inline: true },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Chấm công bất biến theo sự kiện' })
    .setTimestamp();

  const components: Array<ActionRowBuilder<ButtonBuilder>> = [];
  if (result.pendingNoShows.length > 0) {
    const mentions = result.pendingNoShows.slice(0, 30).map((id) => `<@${id}>`);
    const extraCount = result.pendingNoShows.length - mentions.length;
    const suffix = extraCount > 0 ? ` *(và ${extraCount} người khác)*` : '';
    embed.addFields({
      name: `⚠️ Chờ xác nhận No-Show (${result.pendingNoShows.length})`,
      value: `${mentions.join(', ')}${suffix}`.slice(0, 1024),
      inline: false,
    });

    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`evt:noshow-confirm:${event.id}`)
          .setLabel('Xác nhận trừ điểm No-Show')
          .setEmoji('⚠️')
          .setStyle(ButtonStyle.Danger),
      ),
    );
  }

  await interaction.editReply({
    embeds: [embed],
    components,
  });
}

export const eventCommand: SlashCommandModule = {
  minTier: 'MEMBER',
  data: new SlashCommandBuilder()
    .setName('event')
    .setDescription('Tạo và quản lý sự kiện Bang Chiến / Scrim / Phó bản')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Tạo bảng điểm danh sự kiện mới (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('type')
            .setDescription('Loại sự kiện')
            .addChoices(
              { name: 'Bang Chiến 60v60', value: 'BANG_CHIEN_60' },
              { name: 'Bang Chiến 30v30', value: 'BANG_CHIEN_30' },
              { name: 'Scrim / Giao hữu', value: 'SCRIM' },
              { name: 'Phó bản 6 người (Raid 6)', value: 'RAID_6' },
              { name: 'Sự kiện tùy chỉnh', value: 'CUSTOM' },
            )
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('title')
            .setDescription('Tiêu đề trận đấu (vd: Bang Chiến Thứ 7)')
            .setMinLength(1)
            .setMaxLength(120)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('start_time')
            .setDescription('Giờ bắt đầu theo UTC+7 (DD/MM HH:mm hoặc DD/MM/YYYY HH:mm, vd: 20/12 20:00)')
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('opponent')
            .setDescription('Tên bang đối thủ (tùy chọn)')
            .setMaxLength(80)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('max_players')
            .setDescription('Giới hạn khung chính thức (mặc định 60/30/30/6/60)')
            .setMinValue(1)
            .setMaxValue(500)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('party_size')
            .setDescription('Số người mỗi tổ đội (mặc định 6)')
            .setMinValue(1)
            .setMaxValue(20)
            .setRequired(false),
        )
        .addChannelOption((opt) =>
          opt
            .setName('voice_channel')
            .setDescription('Kênh Voice chính của trận (tùy chọn)')
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
            .setRequired(false),
        )
        .addChannelOption((opt) =>
          opt
            .setName('voice_category')
            .setDescription('Danh mục (Category) chứa nhiều kênh Voice cho trận (tùy chọn)')
            .addChannelTypes(ChannelType.GuildCategory)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('recurrence_cron')
            .setDescription('Lịch lặp cron UTC+7 (vd: 0 20 * * 6)')
            .setMaxLength(100)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('remind_before_mins')
            .setDescription('Nhắc trước giờ đánh bao nhiêu phút (mặc định 60)')
            .setMinValue(0)
            .setMaxValue(1440)
            .setRequired(false),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('create_discord_event')
            .setDescription('Tạo thêm Discord Scheduled Event trên server (mặc định false)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('Xem danh sách Bang Chiến & sự kiện sắp tới'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('lock')
        .setDescription('Khóa hoặc mở lại sổ điểm danh của sự kiện (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('event')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('unlock')
            .setDescription('true = Mở lại điểm danh, false = Khóa sổ (mặc định false)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('result')
        .setDescription('Cập nhật kết quả trận đấu và đóng sự kiện (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('event')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('result')
            .setDescription('Kết quả trận đấu')
            .addChoices(
              { name: '🏆 Thắng (WIN)', value: 'WIN' },
              { name: '💀 Thua (LOSS)', value: 'LOSS' },
              { name: '🤝 Hòa (DRAW)', value: 'DRAW' },
            )
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('opponent')
            .setDescription('Cập nhật tên đối thủ nếu cần (tùy chọn)')
            .setMaxLength(80)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('pin-sheet')
        .setDescription('Ghim sự kiện lên tab Doi_Hinh_Chinh của Google Sheets (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('event')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remind')
        .setDescription('Gửi thông báo nhắc lịch cho thành viên đã đăng ký (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('event')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('ping_unsigned')
            .setDescription('Tag thêm thành viên có role Bang nhưng chưa điểm danh (mặc định false)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('checkin-voice')
        .setDescription('Chấm công đa phòng Voice và cộng điểm chuyên cần tự động (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('event_id')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        ),
    ),

  async autocomplete(interaction, ctx) {
    if (!interaction.guildId) {
      await interaction.respond([]);
      return;
    }

    const focused = interaction.options.getFocused(true);
    const queryText = String(focused.value ?? '').trim().toLowerCase();

    const query = ctx.db
      .select()
      .from(events)
      .where(eq(events.guildId, interaction.guildId));
    const allEvents =
      typeof (query as { orderBy?: unknown }).orderBy === 'function'
        ? await query.orderBy(asc(events.startAt))
        : await query;

    const filtered = allEvents.filter((evt) => {
      if (evt.status === 'CANCELLED') return false;
      if (!queryText) return true;
      return (
        evt.title.toLowerCase().includes(queryText) ||
        evt.id.toLowerCase().includes(queryText) ||
        (evt.opponentName?.toLowerCase().includes(queryText) ?? false)
      );
    });

    await interaction.respond(
      filtered.slice(0, 25).map((evt) => ({
        name: `[${evt.status}] ${evt.title} (${evt.id.slice(0, 8)})`.slice(0, 100),
        value: evt.id,
      })),
    );
  },

  async execute(interaction, ctx) {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'list') {
      await handleEventList(interaction, ctx);
      return;
    }

    const { allowed, actualTier } = await checkInteractionTier(interaction, ctx, 'OFFICER');
    if (!allowed) {
      await replyRbacDenied(interaction, 'OFFICER', actualTier, ctx, `cmd:event:${subcommand}`);
      return;
    }

    if (subcommand === 'create') {
      await handleEventCreate(interaction, ctx);
      return;
    }
    if (subcommand === 'lock') {
      await handleEventLock(interaction, ctx);
      return;
    }
    if (subcommand === 'result') {
      await handleEventResult(interaction, ctx);
      return;
    }
    if (subcommand === 'pin-sheet') {
      await handleEventPinSheet(interaction, ctx);
      return;
    }
    if (subcommand === 'remind') {
      await handleEventRemind(interaction, ctx);
      return;
    }
    if (subcommand === 'checkin-voice') {
      await handleEventCheckinVoice(interaction, ctx);
      return;
    }

    await interaction.reply({
      content: '⚠️ Lệnh con `/event` không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
