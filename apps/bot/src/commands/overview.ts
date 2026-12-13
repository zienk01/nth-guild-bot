import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { chunkEmbedLines, groupFieldsIntoEmbedBuckets } from '@nth/shared';
import {
  loadGuildOverviewReport,
  renderProgressBar,
  type OverviewDormantMemberEntry,
} from '../services/analytics.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR, batchEmbedsForMessages } from './helpers.js';

interface EmbedFieldSpec {
  name: string;
  value: string;
  inline: boolean;
}

const MAX_OVERVIEW_FIELD_CHARS = 950;
const MAX_CHUNKED_FIELDS_PER_SECTION = 2;
const MAX_DORMANT_DISPLAY = 12;

function mapChunkedFields(
  chunks: readonly string[],
  singleTitle: string,
  multiTitlePrefix: string,
): EmbedFieldSpec[] {
  return chunks.map((chunk, idx) => ({
    name: (chunks.length === 1 ? singleTitle : `${multiTitlePrefix} (${idx + 1}/${chunks.length})`).slice(
      0,
      256,
    ),
    value: chunk.slice(0, 1024),
    inline: false,
  }));
}

function buildBoundedDormantChunks(
  dormantMembers: readonly OverviewDormantMemberEntry[],
  maxFields: number = MAX_CHUNKED_FIELDS_PER_SECTION,
  maxFieldChars: number = MAX_OVERVIEW_FIELD_CHARS,
): string[] {
  if (dormantMembers.length === 0) {
    return ['✅ Không có thành viên vắng >= 3 trận liên tiếp.'];
  }

  let displayCount = Math.min(dormantMembers.length, MAX_DORMANT_DISPLAY);
  while (displayCount > 0) {
    const lines = dormantMembers.slice(0, displayCount).map((member) => {
      const name = member.ign
        ? `**${member.ign}** (<@${member.discordUserId}>)`
        : `<@${member.discordUserId}>`;
      return `• ${member.emojiMarkup} ${name} — vắng **${member.consecutiveMisses}** trận liên tiếp`;
    });
    const remaining = dormantMembers.length - displayCount;
    if (remaining > 0) {
      lines.push(`*...và ${remaining} thành viên khác.*`);
    }
    const chunks = chunkEmbedLines(lines, maxFieldChars);
    if (chunks.length <= maxFields) {
      return chunks;
    }
    displayCount -= 1;
  }

  return [`*Có ${dormantMembers.length} thành viên vắng >= 3 trận liên tiếp.*`];
}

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

    const sheetLinkText = report.googleSheetUrl
      ? `[Mở Google Sheets Online](${report.googleSheetUrl}) • Đồng bộ tự động: **${report.sheetSyncEnabled ? 'Đang bật' : 'Tạm tắt'}**`
      : '*Chưa liên kết Google Sheet (chạy `/setup sheet <url>`).*';

    const sectChunks = chunkEmbedLines(sectLines, MAX_OVERVIEW_FIELD_CHARS).slice(
      0,
      MAX_CHUNKED_FIELDS_PER_SECTION,
    );
    const topLeaderChunks = chunkEmbedLines(topLeaderLines, MAX_OVERVIEW_FIELD_CHARS).slice(
      0,
      MAX_CHUNKED_FIELDS_PER_SECTION,
    );
    const dormantChunks = buildBoundedDormantChunks(
      report.dormantMembers,
      MAX_CHUNKED_FIELDS_PER_SECTION,
      MAX_OVERVIEW_FIELD_CHARS,
    );

    const fields: EmbedFieldSpec[] = [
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
        value: (chunkEmbedLines(trendLines, MAX_OVERVIEW_FIELD_CHARS)[0] ?? '—').slice(0, 1024),
        inline: false,
      },
      ...mapChunkedFields(
        sectChunks,
        '⚖️ Phân bố 10 Lưu phái toàn Bang',
        '⚖️ Phân bố Lưu phái',
      ),
      {
        name: '⚠️ Cảnh báo thiếu hụt vai trò',
        value: shortageLines.join('\n').slice(0, 1024),
        inline: false,
      },
      ...mapChunkedFields(
        topLeaderChunks,
        `🏅 Top 10 Chuyên cần Mùa ${report.seasonKey}`,
        `🏅 Top 10 Chuyên cần Mùa ${report.seasonKey}`,
      ),
      ...mapChunkedFields(
        dormantChunks,
        `💤 Danh sách ngủ đông (vắng >= 3 trận liên tiếp: ${report.dormantMembers.length})`,
        `💤 Danh sách ngủ đông (vắng >= 3 trận liên tiếp: ${report.dormantMembers.length})`,
      ),
      {
        name: '📊 Google Sheets Online',
        value: sheetLinkText.slice(0, 1024),
        inline: false,
      },
    ];

    const baseTitle = `🏯 Tổng Quan Sức Khỏe Bang Hội — ${report.guildName}`.slice(0, 256);
    const description = `Mùa giải hiện tại: \`${report.seasonKey}\` • Dành riêng cho **Bang Chủ**`;
    const buckets = groupFieldsIntoEmbedBuckets(fields, {
      maxEmbedChars: 5200,
      maxFieldsPerEmbed: 25,
      overheadChars: baseTitle.length + description.length + 300,
    });

    const embeds = (buckets.length > 0 ? buckets : [fields]).map((bucket, idx, arr) => {
      const embed = new EmbedBuilder().setColor(BONG_NGOO_ACCENT_COLOR).addFields(bucket);
      if (idx === 0) {
        embed.setTitle(baseTitle).setDescription(description).setTimestamp();
      } else {
        embed.setTitle(`${baseTitle.slice(0, 230)} (${idx + 1}/${arr.length})`);
      }
      const pageSuffix = arr.length > 1 ? ` • Trang ${idx + 1}/${arr.length}` : '';
      embed.setFooter({ text: `Bổng Ngoo (Tố Vấn) • /overview (Guild Master)${pageSuffix}` });
      return embed;
    });

    const [firstBatch, ...overflowBatches] = batchEmbedsForMessages(embeds);
    if (firstBatch) {
      await interaction.editReply({ embeds: firstBatch });
    }
    for (const batch of overflowBatches) {
      await interaction.followUp({ embeds: batch, flags: MessageFlags.Ephemeral });
    }
  },
};
