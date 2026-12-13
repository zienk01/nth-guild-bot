import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { chunkEmbedLines } from '@nth/shared';
import {
  loadGuildOverviewReport,
  renderProgressBar,
} from '../services/analytics.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR } from './helpers.js';

export const overviewCommand: SlashCommandModule = {
  minTier: 'GUILD_MASTER',
  data: new SlashCommandBuilder()
    .setName('overview')
    .setDescription('Bảng điều khiển tổng quan sức khỏe Bang hội dành cho Bang Chủ (Guild Master)'),

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext): Promise<void> {
    const guildId = interaction.guildId!;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let report;
    try {
      report = await loadGuildOverviewReport(ctx.db, guildId);
    } catch (err) {
      await interaction.editReply({
        content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    const { summary } = report;

    const trendLines =
      report.recentTrends.length > 0
        ? report.recentTrends.map((t) => {
            const unix = Math.floor(t.startAt.getTime() / 1000);
            const bar = renderProgressBar(t.presentCount, summary.totalActiveMembers, 8);
            return `• <t:${unix}:d> **${t.title.slice(0, 28)}**: \`${bar}\` **${t.attendancePct.toFixed(1)}%** (${t.presentCount}/${summary.totalActiveMembers})`;
          })
        : ['*Chưa có trận hoàn tất để tính xu hướng 4 tuần.*'];

    const sectLines =
      report.sectDistribution.length > 0
        ? report.sectDistribution.map((sect) => {
            const bar = renderProgressBar(sect.count, summary.totalActiveMembers, 10);
            return `${sect.emojiMarkup} **${sect.className}**: \`${bar}\` **${sect.count}** (${sect.pct.toFixed(1)}%)`;
          })
        : ['*Chưa có dữ liệu lưu phái.*'];

    const shortageLines: string[] = [];
    if (summary.shortageWarnings.includes('HEALER')) {
      shortageLines.push('🚨 Thiếu **Tố Vấn / Healer** (< 12% quân số hoặc = 0)');
    }
    if (summary.shortageWarnings.includes('TANK')) {
      shortageLines.push('🚨 Thiếu **Thiết Y / Tank** (< 10% quân số hoặc = 0)');
    }
    if (shortageLines.length === 0) {
      shortageLines.push('✅ Tỷ lệ Healer (>= 12%) và Tank (>= 10%) đạt chuẩn.');
    }

    const topLeaderLines =
      report.topLeaders.length > 0
        ? report.topLeaders.map((leader, idx) => {
            const medal =
              idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `**#${idx + 1}**`;
            const name = leader.ign ? `**${leader.ign}**` : `<@${leader.discordUserId}>`;
            return `${medal} ${leader.emojiMarkup} ${name} — **${leader.earnedPoints}** điểm (BC: ${leader.bcCount}, Scrim: ${leader.scrimCount})`;
          })
        : ['*Chưa phát sinh điểm chuyên cần trong mùa này.*'];

    const dormantLines =
      report.dormantMembers.length > 0
        ? report.dormantMembers.slice(0, 12).map((member) => {
            const name = member.ign
              ? `**${member.ign}** (<@${member.discordUserId}>)`
              : `<@${member.discordUserId}>`;
            return `• ${member.emojiMarkup} ${name} — vắng **${member.consecutiveMisses}** trận liên tiếp`;
          })
        : ['✅ Không có thành viên vắng >= 3 trận liên tiếp.'];
    if (report.dormantMembers.length > 12) {
      dormantLines.push(`*...và ${report.dormantMembers.length - 12} thành viên khác.*`);
    }

    const sheetLinkText = report.googleSheetUrl
      ? `[Mở Google Sheets Online](${report.googleSheetUrl}) • Đồng bộ tự động: **${report.sheetSyncEnabled ? 'Đang bật' : 'Tạm tắt'}**`
      : '*Chưa liên kết Google Sheet (chạy `/setup sheet <url>`).*';

    const sectChunks = chunkEmbedLines(sectLines, 950);

    const embed = new EmbedBuilder()
      .setColor(BONG_NGOO_ACCENT_COLOR)
      .setTitle(`🏯 Tổng Quan Sức Khỏe Bang Hội — ${report.guildName}`)
      .setDescription(`Mùa giải hiện tại: \`${report.seasonKey}\` • Dành riêng cho **Bang Chủ**`)
      .addFields(
        {
          name: '👥 Quân số Active',
          value: `**${summary.totalActiveMembers}** hồ sơ`,
          inline: true,
        },
        {
          name: '📈 Chuyên cần 4 trận gần nhất',
          value: `**${summary.recentAttendanceRatePct.toFixed(1)}%**`,
          inline: true,
        },
        {
          name: '🏆 Thành tích (W/L/D)',
          value: `**${summary.winCount}W - ${summary.lossCount}L - ${summary.drawCount}D** (${summary.winRatePct.toFixed(1)}%)`,
          inline: true,
        },
        {
          name: '📅 Xu hướng đi trận gần đây',
          value: (chunkEmbedLines(trendLines, 950)[0] ?? '—').slice(0, 1024),
          inline: false,
        },
        ...sectChunks.slice(0, 2).map((chunk, idx) => ({
          name:
            sectChunks.length === 1
              ? '⚖️ Phân bố 10 Lưu phái toàn Bang'
              : `⚖️ Phân bố Lưu phái (${idx + 1}/${Math.min(2, sectChunks.length)})`,
          value: chunk.slice(0, 1024),
          inline: false,
        })),
        {
          name: '⚠️ Cảnh báo thiếu hụt vai trò',
          value: shortageLines.join('\n').slice(0, 1024),
          inline: false,
        },
        {
          name: `🏅 Top 10 Chuyên cần Mùa ${report.seasonKey}`,
          value: (chunkEmbedLines(topLeaderLines, 950)[0] ?? '—').slice(0, 1024),
          inline: false,
        },
        {
          name: `💤 Danh sách ngủ đông (vắng >= 3 trận liên tiếp: ${report.dormantMembers.length})`,
          value: (chunkEmbedLines(dormantLines, 950)[0] ?? '—').slice(0, 1024),
          inline: false,
        },
        {
          name: '📊 Google Sheets Online',
          value: sheetLinkText.slice(0, 1024),
          inline: false,
        },
      )
      .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • /overview (Guild Master)' })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};
