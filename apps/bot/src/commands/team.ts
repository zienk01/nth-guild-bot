import { asc, eq } from 'drizzle-orm';
import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { events } from '@nth/db';
import { chunkEmbedLines } from '@nth/shared';
import { formatDiscordMessageLink, resolveGuildEvent } from '../services/roster.service.js';
import {
  autoBalanceAndSaveSquads,
  initEventSquads,
  loadEventTeamRoster,
  moveMemberToSquad,
  renderTeamRosterEmbeds,
} from '../services/team.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR, fetchGuildRow } from './helpers.js';

const MAX_MESSAGE_EMBED_CHARS = 5850;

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

async function fetchSendableChannelById(
  interaction: ChatInputCommandInteraction,
  channelId: string,
): Promise<SendableChannelLike | null> {
  try {
    const fromGuild = await interaction.guild?.channels?.fetch?.(channelId);
    const sendableGuild = asSendableChannel(fromGuild);
    if (sendableGuild) {
      return sendableGuild;
    }
  } catch {
    // Fall through to client fetch
  }

  try {
    const fromClient = await interaction.client?.channels?.fetch?.(channelId);
    const sendableClient = asSendableChannel(fromClient);
    if (sendableClient) {
      return sendableClient;
    }
  } catch {
    // Fall through
  }

  return null;
}

async function resolveTargetPublishChannel(
  interaction: ChatInputCommandInteraction,
  explicitChannel: unknown,
  preferredChannelId: string | null | undefined,
): Promise<SendableChannelLike | null> {
  if (explicitChannel !== null && explicitChannel !== undefined) {
    const directExplicit = asSendableChannel(explicitChannel);
    if (directExplicit) {
      return directExplicit;
    }

    const explicitId =
      typeof explicitChannel === 'object' &&
      'id' in explicitChannel &&
      typeof (explicitChannel as { id?: unknown }).id === 'string'
        ? (explicitChannel as { id: string }).id
        : null;

    if (!explicitId) {
      return null;
    }

    return fetchSendableChannelById(interaction, explicitId);
  }

  if (preferredChannelId) {
    const preferred = await fetchSendableChannelById(interaction, preferredChannelId);
    if (preferred) {
      return preferred;
    }
  }

  return asSendableChannel(interaction.channel);
}

function batchEmbedsForMessages(embeds: readonly EmbedBuilder[]): EmbedBuilder[][] {
  const batches: EmbedBuilder[][] = [];
  let currentBatch: EmbedBuilder[] = [];
  let currentChars = 0;

  for (const embed of embeds) {
    const jsonChars = JSON.stringify(embed.toJSON()).length;
    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= 10 || currentChars + jsonChars > MAX_MESSAGE_EMBED_CHARS)
    ) {
      batches.push(currentBatch);
      currentBatch = [];
      currentChars = 0;
    }
    currentBatch.push(embed);
    currentChars += jsonChars;
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  return batches;
}

async function handleTeamInit(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEventId = interaction.options.getString('event_id', true);
  const squadCount = interaction.options.getInteger('squad_count');
  const partySize = interaction.options.getInteger('party_size');

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const event = await resolveGuildEvent(ctx.db, guildId, rawEventId);
  if (!event) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy sự kiện khớp với \`${rawEventId}\`.`,
    });
    return;
  }

  const created = await initEventSquads(ctx.db, event.id, {
    squadCount: squadCount ?? undefined,
    partySize: partySize ?? undefined,
  });

  ctx.sheetsSync?.schedule(guildId, event.id);

  const lines = created.map(
    (sq) =>
      `• **${sq.name}** — Vai trò: \`${sq.laneRole ?? 'FLEX'}\` — Tối đa: **${sq.maxSlots}** người`,
  );
  const chunks = chunkEmbedLines(lines, 950);

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`🛡️ Đã Khởi Tạo ${created.length} Tổ Đội — ${event.title}`)
    .setDescription(
      `Mã sự kiện: \`${event.id.slice(0, 8)}\` • Dùng \`/team auto-balance\` để tự động chia đội hình.`,
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • /team init' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name: chunks.length === 1 ? 'Danh sách tổ đội' : `Danh sách tổ đội (${idx + 1}/${chunks.length})`,
      value: chunk,
      inline: false,
    });
  });

  await interaction.editReply({ embeds: [embed] });
}

async function handleTeamAutoBalance(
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

  const balanced = await autoBalanceAndSaveSquads(ctx.db, event.id, interaction.user.id);
  ctx.sheetsSync?.schedule(guildId, event.id);

  const roster = await loadEventTeamRoster(ctx.db, event.id);
  const squads = roster?.squads ?? [];
  const totalAssigned = balanced.squads.reduce((sum, sq) => sum + sq.members.length, 0);

  const summaryLines = squads.map((sq) => {
    const leader = sq.members.find((m) => m.isLeader);
    const leaderText = leader
      ? ` • 👑 ${leader.ign ? `**${leader.ign}**` : `<@${leader.discordUserId}>`}`
      : '';
    const totalPower = sq.members.reduce((sum, m) => sum + Math.max(0, m.combatPower), 0);
    return `• **${sq.name ?? `Tổ Đội ${sq.squadIndex}`}** [\`${sq.laneRole ?? 'FLEX'}\`] — **${sq.members.length}/${sq.maxSlots}** • CL: \`${totalPower.toLocaleString('en-US')}\`${leaderText}`;
  });

  const chunks = chunkEmbedLines(
    summaryLines.length > 0 ? summaryLines : ['*Chưa có tổ đội nào được tạo.*'],
    950,
  );

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`⚖️ Đã Chia Tổ Tự Động — ${event.title}`)
    .setDescription(
      [
        `👥 Đã xếp vào tổ đội: **${totalAssigned}** thành viên (\`CONFIRMED\`)`,
        `🪑 Dự bị / Chờ xếp: **${balanced.reserves.length}**`,
        `📢 Dùng \`/team publish\` để đăng bảng đội hình hoàn chỉnh ra kênh.`,
      ].join('\n'),
    )
    .setFooter({ text: `Bổng Ngoo (Tố Vấn) • ID: ${event.id.slice(0, 8)}` })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name: chunks.length === 1 ? 'Tóm tắt các tổ đội' : `Tóm tắt các tổ đội (${idx + 1}/${chunks.length})`,
      value: chunk,
      inline: false,
    });
  });

  await interaction.editReply({ embeds: [embed] });
}

async function handleTeamMove(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEventId = interaction.options.getString('event_id', true);
  const targetUser = interaction.options.getUser('user', true);
  const squadIndex = interaction.options.getInteger('squad', true);
  const isLeaderOpt = interaction.options.getBoolean('is_leader');

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const event = await resolveGuildEvent(ctx.db, guildId, rawEventId);
  if (!event) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy sự kiện khớp với \`${rawEventId}\`.`,
    });
    return;
  }

  let moved: { squadIndex: number; slotIndex: number };
  try {
    moved = await moveMemberToSquad(ctx.db, {
      eventId: event.id,
      userId: targetUser.id,
      targetSquadIndex: squadIndex,
      isLeader: isLeaderOpt ?? undefined,
      officerId: interaction.user.id,
    });
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  ctx.sheetsSync?.schedule(guildId, event.id);

  const leaderNote =
    isLeaderOpt === true
      ? ' và phong làm 👑 **Đội trưởng**'
      : isLeaderOpt === false
        ? ' (đã gỡ quyền Đội trưởng)'
        : '';

  await interaction.editReply({
    content: `✅ Đã chuyển <@${targetUser.id}> vào **Tổ Đội ${moved.squadIndex}** (Vị trí **#${moved.slotIndex}**)${leaderNote} cho trận **${event.title}** (\`${event.id.slice(0, 8)}\`).`,
  });
}

async function handleTeamPublish(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEventId = interaction.options.getString('event_id', true);
  const explicitChannel = interaction.options.getChannel('channel');

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const [event, guildRow] = await Promise.all([
    resolveGuildEvent(ctx.db, guildId, rawEventId),
    fetchGuildRow(ctx.db, guildId),
  ]);

  if (!event) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy sự kiện khớp với \`${rawEventId}\`.`,
    });
    return;
  }

  const roster = await loadEventTeamRoster(ctx.db, event.id);
  if (!roster || roster.squads.length === 0) {
    await interaction.editReply({
      content:
        '⚠️ Sự kiện này chưa khởi tạo tổ đội. Hãy chạy `/team init` hoặc `/team auto-balance` trước nhé!',
    });
    return;
  }

  const targetChannel = await resolveTargetPublishChannel(
    interaction,
    explicitChannel,
    event.channelId ?? guildRow?.defaultEventChannelId,
  );
  if (!targetChannel) {
    await interaction.editReply({
      content:
        '⚠️ Không tìm thấy kênh văn bản hợp lệ để công bố đội hình. Hãy chọn `channel` hoặc chạy lệnh trong kênh cần đăng.',
    });
    return;
  }

  const embeds = renderTeamRosterEmbeds(event.title, roster.squads, roster.reserves);
  const batches = batchEmbedsForMessages(embeds);

  let firstMessageId: string | null = null;
  let firstChannelId = targetChannel.id;

  for (const batch of batches) {
    const sent = await targetChannel.send({ embeds: batch });
    if (!firstMessageId) {
      firstMessageId = sent.id;
      firstChannelId = sent.channelId ?? targetChannel.id;
    }
  }

  ctx.sheetsSync?.schedule(guildId, event.id);

  const link = firstMessageId
    ? formatDiscordMessageLink(guildId, firstChannelId, firstMessageId)
    : null;

  await interaction.editReply({
    content: link
      ? `📣 Đã công bố đội hình **${event.title}** (${roster.squads.length} tổ đội) tại <#${firstChannelId}>: [Xem tin nhắn](${link})`
      : `📣 Đã công bố đội hình **${event.title}** (${roster.squads.length} tổ đội) tại <#${firstChannelId}>.`,
  });
}

export const teamCommand: SlashCommandModule = {
  minTier: 'OFFICER',
  data: new SlashCommandBuilder()
    .setName('team')
    .setDescription('Quản lý tổ đội Bang Chiến: khởi tạo, cân bằng tự động, điều chuyển, công bố (Officer)')
    .addSubcommand((sub) =>
      sub
        .setName('init')
        .setDescription('Khởi tạo danh sách tổ đội 1..N kèm vai trò tuyến (OFFENSE/DEFENSE/FLANK/TOWER)')
        .addStringOption((opt) =>
          opt
            .setName('event_id')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('squad_count')
            .setDescription('Số lượng tổ đội cần tạo (mặc định theo khung sự kiện)')
            .setMinValue(1)
            .setMaxValue(50)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('party_size')
            .setDescription('Số thành viên tối đa mỗi tổ đội (mặc định theo sự kiện)')
            .setMinValue(1)
            .setMaxValue(20)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('auto-balance')
        .setDescription('Tự động chia tổ cân bằng Công lực, Tố Vấn & Tiền tuyến từ danh sách CONFIRMED')
        .addStringOption((opt) =>
          opt
            .setName('event_id')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('move')
        .setDescription('Điều chuyển thành viên sang tổ đội chỉ định hoặc thay đổi Đội trưởng')
        .addStringOption((opt) =>
          opt
            .setName('event_id')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addUserOption((opt) =>
          opt
            .setName('user')
            .setDescription('Thành viên cần điều chuyển')
            .setRequired(true),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('squad')
            .setDescription('Số thứ tự tổ đội đích (>= 1)')
            .setMinValue(1)
            .setMaxValue(50)
            .setRequired(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('is_leader')
            .setDescription('Đặt làm Đội trưởng (true) hoặc gỡ quyền Đội trưởng (false)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('publish')
        .setDescription('Công bố bảng đội hình hoàn chỉnh kèm logo phái & vương miện đội trưởng')
        .addStringOption((opt) =>
          opt
            .setName('event_id')
            .setDescription('Chọn sự kiện hoặc nhập mã ngắn 8 ký tự')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Kênh đăng bảng đội hình (mặc định kênh sự kiện)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false),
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
    if (subcommand === 'init') {
      await handleTeamInit(interaction, ctx);
      return;
    }
    if (subcommand === 'auto-balance') {
      await handleTeamAutoBalance(interaction, ctx);
      return;
    }
    if (subcommand === 'move') {
      await handleTeamMove(interaction, ctx);
      return;
    }
    if (subcommand === 'publish') {
      await handleTeamPublish(interaction, ctx);
      return;
    }

    await interaction.reply({
      content: '⚠️ Lệnh con `/team` không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
