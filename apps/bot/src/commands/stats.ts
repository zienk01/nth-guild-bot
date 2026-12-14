import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { chunkEmbedLines, type MatchResult } from '@nth/shared';
import { checkInteractionTier, replyRbacDenied } from '../events/interactionCreate.js';
import {
  loadLeaderEventStats,
  loadMemberPersonalStats,
  renderProgressBar,
} from '../services/analytics.service.js';
import { formatEventStatusBadge } from '../services/roster.service.js';
import { formatLaneBadge } from '../services/team.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import {
  BONG_NGOO_ACCENT_COLOR,
  parseHexColor,
  respondEventAutocomplete,
} from './helpers.js';

const RESULT_BADGES: Record<MatchResult | 'PENDING', string> = {
  WIN: '🏆 Thắng',
  LOSS: '💀 Thua',
  DRAW: '🤝 Hòa',
  PENDING: '⏳ Chưa chốt',
};

export type MemberPersonalStatsReport = Awaited<ReturnType<typeof loadMemberPersonalStats>>;

export function buildMemberStatsEmbed(report: MemberPersonalStatsReport): EmbedBuilder {
  const classLabel = report.primaryClass
    ? `${report.primaryClass.emojiMarkup} **${report.primaryClass.nameVi}**`
    : '❔ *Chưa chọn lưu phái*';
  const rankLabel =
    report.rank !== null
      ? `**#${report.rank}** / ${report.totalRanked}`
      : '*Chưa có hạng mùa này*';

  const embed = new EmbedBuilder()
    .setColor(parseHexColor(report.primaryClass?.colorHex, BONG_NGOO_ACCENT_COLOR))
    .setAuthor({ name: `🍃 Thành tích  •  Mùa ${report.seasonKey}` })
    .setTitle(report.ign || 'Thành tích cá nhân')
    .setDescription(`**${report.guildName}**  ·  <@${report.discordUserId}>`)
    .addFields(
      { name: '🏆 Xếp hạng', value: rankLabel, inline: true },
      { name: 'Lưu phái chính', value: classLabel, inline: true },
      {
        name: 'Công lực',
        value: `⚔️ **${report.combatPower.toLocaleString('en-US')}**`,
        inline: true,
      },
      {
        name: '🏅 Chuyên cần',
        value: `**${report.earnedPoints}** điểm`,
        inline: true,
      },
      {
        name: '🎁 Đổi quà',
        value: `**${report.spendablePoints}** điểm`,
        inline: true,
      },
      {
        name: '📈 Hành trình mùa này',
        value: [
          `• Bang Chiến: **${report.bcCount}** trận`,
          `• Scrim / Phó bản: **${report.scrimCount}** trận`,
          `• Dự bị: **${report.benchCount}** trận`,
          `• Vắng không phép: **${report.noShowCount}** lần`,
        ].join('\n'),
        inline: false,
      },
    )
    .setFooter({ text: 'Bổng Ngoo • /stats me' })
    .setTimestamp();

  if (report.primaryClass?.logoUrl) {
    embed.setThumbnail(report.primaryClass.logoUrl);
  }

  return embed;
}

async function handleStatsMe(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let report;
  try {
    report = await loadMemberPersonalStats(ctx.db, guildId, interaction.user.id);
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  await interaction.editReply({ embeds: [buildMemberStatsEmbed(report)] });
}

async function handleStatsLeader(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const rawEventId = interaction.options.getString('event_id');

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let report;
  try {
    report = await loadLeaderEventStats(ctx.db, guildId, rawEventId);
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  if (!report.event) {
    await interaction.editReply({
      content: '📭 Bang hội chưa có sự kiện nào để thống kê. Hãy tạo trận bằng `/event create`.',
    });
    return;
  }

  const evt = report.event;
  const unix = Math.floor((evt.startAt instanceof Date ? evt.startAt : new Date(evt.startAt)).getTime() / 1000);
  const capBar = renderProgressBar(report.confirmedCount, evt.maxPlayers, 12);

  const missingParts: string[] = [];
  if (report.missingHealers > 0) {
    missingParts.push(
      `⚠️ Thiếu **Tố Vấn**: có **${report.healerCount}/${report.targetSquadCount}** · Cần thêm **${report.missingHealers}**`,
    );
  } else {
    missingParts.push(`✅ Đủ **Tố Vấn**: **${report.healerCount}/${report.targetSquadCount}**`);
  }
  if (report.missingTanks > 0) {
    missingParts.push(
      `⚠️ Thiếu **Thiết Y**: có **${report.tankCount}/${report.targetSquadCount}** · Cần thêm **${report.missingTanks}**`,
    );
  } else {
    missingParts.push(`✅ Đủ **Thiết Y**: **${report.tankCount}/${report.targetSquadCount}**`);
  }
  if (report.unknownClassCount > 0) {
    missingParts.push(`❔ Chưa rõ phái: **${report.unknownClassCount}** người`);
  }

  const squadLines =
    report.squadPowerStats.length > 0
      ? report.squadPowerStats.map((sq) => {
          const lane = formatLaneBadge(sq.laneRole);
          return `• **${sq.name}**${lane} · ${sq.memberCount}/${sq.maxSlots} — TB: \`${sq.avgCombatPower.toLocaleString('en-US')}\` • Tổng: \`${sq.totalCombatPower.toLocaleString('en-US')}\``;
        })
      : [
          `*Chưa chia tổ. Dùng \`/team init\` và \`/team auto-balance\` nha! Công lực trung bình: \`${report.overallAvgCombatPower.toLocaleString('en-US')}\`.*`,
        ];

  const pendingNoShowLines = report.pendingNoShows.map((m) =>
    m.ign ? `• **${m.ign}** <@${m.discordUserId}>` : `• <@${m.discordUserId}>`,
  );
  const pendingNoShowText =
    pendingNoShowLines.length > 0
      ? (chunkEmbedLines(pendingNoShowLines, 950)[0] ?? '—')
      : '✅ Không còn ai chờ xác nhận vắng.';

  const historyLines: string[] = [];
  if (report.headToHead) {
    const h2h = report.headToHead;
    historyLines.push(
      `⚔️ Đối đầu **${h2h.opponentName}**: **${h2h.wins}W - ${h2h.losses}L - ${h2h.draws}D**`,
    );
  }
  if (report.recentMatches.length > 0) {
    for (const m of report.recentMatches.slice(0, 5)) {
      const mUnix = Math.floor(m.startAt.getTime() / 1000);
      const opp = m.opponentName ? ` vs **${m.opponentName}**` : '';
      historyLines.push(`• ${RESULT_BADGES[m.matchResult]} • ${m.title}${opp} · <t:${mUnix}:d>`);
    }
  } else {
    historyLines.push('*Chưa có trận đấu nào chốt kết quả.*');
  }

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`🎖️ Báo cáo trận  · ${evt.title}`)
    .setDescription(
      [
        `${formatEventStatusBadge(evt)} · \`${evt.id.slice(0, 8)}\`\n🕒 <t:${unix}:F>`,
        evt.opponentName ? `⚔️ Đối thủ: **${evt.opponentName}**` : null,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .addFields(
      {
        name: '👥 Quân số điểm danh',
        value: [
          `\`${capBar}\` **${report.confirmedCount}/${evt.maxPlayers}** Chính thức`,
          `🪑 Dự bị: **${report.benchCount}** • ⏰ Vào trễ: **${report.tentativeCount}** • 🌙 Xin vắng: **${report.absentCount}**`,
        ].join('\n'),
        inline: false,
      },
      {
        name: '🧩 Tố Vấn và Thiết Y',
        value: missingParts.join('\n').slice(0, 1024),
        inline: false,
      },
      {
        name: `⚔️ Công lực từng tổ  ·  Trung bình ${report.overallAvgCombatPower.toLocaleString('en-US')}`,
        value: chunkEmbedLines(squadLines, 950)[0] ?? '—',
        inline: false,
      },
      {
        name: `⚠️ Chờ xác nhận vắng: ${report.pendingNoShows.length}  ·  Đã chốt: ${report.confirmedNoShowCount}`,
        value: pendingNoShowText.slice(0, 1024),
        inline: false,
      },
      {
        name: '📜 Lịch sử đối đầu gần đây',
        value: (chunkEmbedLines(historyLines, 950)[0] ?? '—').slice(0, 1024),
        inline: false,
      },
    )
    .setFooter({ text: 'Bổng Ngoo  • /stats leader' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

export const statsCommand: SlashCommandModule = {
  minTier: 'MEMBER',
  data: new SlashCommandBuilder()
    .setName('stats')
    .setDescription('Xem thống kê điểm cá nhân hoặc báo cáo tác chiến cho Leader')
    .addSubcommand((sub) =>
      sub
        .setName('me')
        .setDescription('Xem điểm chuyên cần, số dư đổi quà, hạng mùa và số trận của bạn'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('leader')
        .setDescription('Xem phân tích quân số, thiếu Tố Vấn/Thiết Y, công lực tổ đội & lịch sử đối thủ (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('event_id')
            .setDescription('Chọn sự kiện cần phân tích (mặc định trận chính sắp tới)')
            .setAutocomplete(true)
            .setRequired(false),
        ),
    ),

  async autocomplete(interaction, ctx) {
    await respondEventAutocomplete(interaction, ctx.db);
  },

  async execute(interaction, ctx) {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'me') {
      await handleStatsMe(interaction, ctx);
      return;
    }
    if (subcommand === 'leader') {
      const { allowed, actualTier } = await checkInteractionTier(interaction, ctx, 'OFFICER');
      if (!allowed) {
        await replyRbacDenied(interaction, 'OFFICER', actualTier, ctx, 'cmd:stats:leader');
        return;
      }
      await handleStatsLeader(interaction, ctx);
      return;
    }

    await interaction.reply({
      content: '⚠️ Lệnh con `/stats` không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
