import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { DEFAULT_COMMAND_PREFIX, formatPrefixUsage } from '@nth/shared';
import { prefixChannelNotice } from '../services/prefix.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR, fetchGuildRow } from './helpers.js';

export type HelpCategory = 'all' | 'member' | 'officer' | 'gm' | 'prefix';

export function normalizeHelpCategory(raw?: string | null): HelpCategory {
  const value = raw?.trim().toLowerCase();
  if (value === 'member' || value === 'tv' || value === 'thanhvien') return 'member';
  if (value === 'officer' || value === 'leader' || value === 'ld') return 'officer';
  if (value === 'gm' || value === 'bangchu' || value === 'admin') return 'gm';
  if (value === 'prefix' || value === 'boo' || value === 'nhanh') return 'prefix';
  return 'all';
}

/**
 * Build the Bổng Ngoo help embed for both `/help` and `<prefix> help`.
 */
export function buildHelpEmbed(
  rawPrefix: string | null | undefined,
  category: HelpCategory = 'all',
  botAvatarUrl?: string | null,
): EmbedBuilder {
  const prefix = rawPrefix?.trim() || DEFAULT_COMMAND_PREFIX;
  const exHelp = formatPrefixUsage(prefix, 'help');
  const exPing = formatPrefixUsage(prefix, 'ping');
  const exClass = formatPrefixUsage(prefix, 'class');
  const exEvent = formatPrefixUsage(prefix, 'event');
  const exProfile = formatPrefixUsage(prefix, 'profile [@user]');
  const exStats = formatPrefixUsage(prefix, 'stats');
  const exTop = formatPrefixUsage(prefix, 'top');
  const exOverview = formatPrefixUsage(prefix, 'overview');
  const exPrefix = formatPrefixUsage(prefix, 'prefix <mới>');

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle('🌸 Bổng Ngoo (Phái Tố Vấn) — Sổ Tay Lệnh Bang Hội')
    .setDescription(
      [
        `Chào đồng đạo! Bổng Ngoo hỗ trợ quản lý **Bang Chiến / Scrim Nghịch Thủy Hàn**, điểm danh, xếp đội 6 người, tích điểm và đồng bộ **Google Sheets**.`,
        `• **Slash Command:** gõ \`/\` để có gợi ý đầy đủ & form thao tác.`,
        `• **Prefix hiện tại của server:** \`${prefix}\` *(ví dụ: \`${exHelp}\`, \`${exClass}\` — Bang Chủ đổi bằng \`/setup prefix\` hoặc \`${exPrefix}\`)*`,
      ].join('\n'),
    )
    .setFooter({
      text: `Bổng Ngoo (Tố Vấn) • Prefix: ${prefix} • Dùng /help nhom:<mục> để lọc nhanh`,
    })
    .setTimestamp();

  if (botAvatarUrl) {
    embed.setThumbnail(botAvatarUrl);
  }

  const memberField = {
    name: '👤 Thành Viên (Ai cũng dùng được)',
    value: [
      '• `/help [nhom]` — Xem sổ tay lệnh (lọc theo nhóm)',
      '• `/profile set` — Đăng ký IGN, Lưu phái chính/phụ & Công lực',
      '• `/profile view [user]` — Xem hồ sơ nhân vật',
      '• `/class list` — Xem 10 lưu phái Nghịch Thủy Hàn & logo',
      '• `/event list` — Xem lịch Bang Chiến / Scrim sắp tới',
      '• `/stats me` — Xem điểm chuyên cần, số dư đổi quà & hạng cá nhân',
      '• `/points leaderboard` • `/points history` — BXH & lịch sử điểm',
    ].join('\n'),
    inline: false,
  };

  const officerField = {
    name: '⚔️ Officer / Leader (Điều hành Bang Chiến)',
    value: [
      '• `/event create` • `lock` • `complete` • `remind` — Tạo lịch, khóa sổ, chốt trận, réo điểm danh',
      '• `/event checkin-voice` • `noshow` — Chấm công Voice đa phòng & xử lý No-Show',
      '• `/team auto-balance` • `swap` • `set-lane` • `publish` — Tự chia tổ 6 người & đăng đội hình',
      '• `/class add` • `set-logo` • `toggle` — Quản lý lưu phái & tải logo tùy chỉnh',
      '• `/points adjust` — Thưởng / phạt / đổi quà cho thành viên',
      '• `/export excel` • `sheet-sync` • `/stats leader` — Xuất `.xlsx`, đồng bộ Sheets & thống kê trận',
    ].join('\n'),
    inline: false,
  };

  const gmField = {
    name: '🏯 Bang Chủ / Guild Master (Hệ thống)',
    value: [
      '• `/setup init` — Khởi tạo bang, phân quyền 3 cấp & đồng bộ 10 logo',
      '• `/setup prefix <prefix>` — Đổi prefix gọi bot của server (mặc định: `boo`)',
      '• `/setup sheet <url>` — Liên kết Google Sheets (Excel Online) realtime',
      '• `/points rules` • `season-rollover` — Cấu hình quy tắc điểm & kết chuyển mùa',
      '• `/overview` — Dashboard tổng quan sức khỏe Bang hội',
      '• `/debug health` • `logs` — Kiểm tra trạng thái Bot / DB & log hệ thống',
    ].join('\n'),
    inline: false,
  };

  const prefixField = {
    name: `⚡ Lệnh Nhanh Bằng Prefix (\`${prefix}\`)`,
    value: [
      `• \`${prefix}\` — Gọi Bổng Ngoo chào & xem prefix hiện tại`,
      `• \`${exHelp}\` *(thêm \`member\` / \`officer\` / \`gm\` / \`prefix\`)* — Xem sổ tay lệnh`,
      `• \`${exPing}\` — Kiểm tra độ trễ Discord & Database`,
      `• \`${exClass}\` *(hoặc \`phai\`)* — Danh sách lưu phái bang`,
      `• \`${exEvent}\` *(hoặc \`lich\`)* — Lịch Bang Chiến / Scrim đang mở`,
      `• \`${exProfile}\` — Xem hồ sơ IGN, phái & công lực`,
      `• \`${exStats}\` — Xem điểm chuyên cần & hạng cá nhân`,
      `• \`${exTop}\` *(hoặc \`rank\`)* — Top 10 BXH chuyên cần mùa`,
      `• \`${exOverview}\` — Tổng quan Bang hội *(Bang Chủ)*`,
      `• \`${exPrefix}\` — Đổi prefix gọi bot *(Bang Chủ)*`,
    ].join('\n'),
    inline: false,
  };

  if (category === 'member') {
    embed.addFields(memberField);
  } else if (category === 'officer') {
    embed.addFields(officerField);
  } else if (category === 'gm') {
    embed.addFields(gmField);
  } else if (category === 'prefix') {
    embed.addFields(prefixField);
  } else {
    embed.addFields(memberField, officerField, gmField, prefixField);
  }

  return embed;
}

export const helpCommand: SlashCommandModule = {
  minTier: 'MEMBER',
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Xem sổ tay hướng dẫn tất cả lệnh Slash và lệnh Prefix của Bổng Ngoo')
    .addStringOption((opt) =>
      opt
        .setName('nhom')
        .setDescription('Lọc theo nhóm lệnh (mặc định: xem tất cả)')
        .setRequired(false)
        .addChoices(
          { name: 'Tất cả lệnh', value: 'all' },
          { name: 'Thành viên (Member)', value: 'member' },
          { name: 'Officer / Leader', value: 'officer' },
          { name: 'Bang Chủ (Guild Master)', value: 'gm' },
          { name: 'Lệnh nhanh bằng Prefix (boo)', value: 'prefix' },
        ),
    ),

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext): Promise<void> {
    const guildId = interaction.guildId!;
    const category = normalizeHelpCategory(interaction.options.getString('nhom'));

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const prefix = ctx.prefixCache
      ? await ctx.prefixCache.get(ctx.db, guildId)
      : (await fetchGuildRow(ctx.db, guildId))?.commandPrefix?.trim() || DEFAULT_COMMAND_PREFIX;

    const avatarUrl =
      typeof interaction.client.user?.displayAvatarURL === 'function'
        ? interaction.client.user.displayAvatarURL()
        : null;

    const embed = buildHelpEmbed(prefix, category, avatarUrl);
    await interaction.editReply({ content: prefixChannelNotice(interaction), embeds: [embed] });
  },
};
