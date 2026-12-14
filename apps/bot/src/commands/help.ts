import {
  ActionRowBuilder,
  EmbedBuilder,
  StringSelectMenuBuilder,
  type StringSelectMenuInteraction,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { DEFAULT_COMMAND_PREFIX, formatPrefixUsage } from '@nth/shared';
import { prefixChannelNotice } from '../services/prefix.service.js';
import type { BotContext, ComponentHandler, SlashCommandModule } from '../types.js';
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

const HELP_PAGES = {
  all: { label: 'Trang chính', emoji: '🌸', color: BONG_NGOO_ACCENT_COLOR },
  prefix: { label: 'Lệnh nhanh', emoji: '⚡', color: 0xf1af47 },
  member: { label: 'Thành viên', emoji: '🍃', color: 0x36b396 },
  officer: { label: 'Điều hành trận', emoji: '⚔️', color: 0x7289da },
  gm: { label: 'Bang Chủ', emoji: '👑', color: 0xa47adb },
} satisfies Record<HelpCategory, { label: string; emoji: string; color: number }>;

export function buildHelpEmbed(
  rawPrefix: string | null | undefined,
  category: HelpCategory = 'all',
  botAvatarUrl?: string | null,
): EmbedBuilder {
  const prefix = rawPrefix?.trim() || DEFAULT_COMMAND_PREFIX;
  const cmd = (name: string) => `\`${formatPrefixUsage(prefix, name)}\``;
  const page = HELP_PAGES[category];
  const embed = new EmbedBuilder()
    .setColor(page.color)
    .setTitle(category === 'all' ? '🌸 Sổ tay của Bổng Ngoo' : `${page.emoji} ${page.label}`)
    .setDescription(category === 'all'
      ? `Gọi \`${prefix}\` là Bổng có mặt! Muốn xem kỹ phần nào thì chọn ở dưới nha.`
      : `Gọi Bổng bằng \`${prefix}\`  •  Mở sổ tay bằng ${cmd('help')}`)
    .setFooter({ text: 'Bổng Ngoo  •  Nghịch Thủy Hàn' });

  if (botAvatarUrl) embed.setThumbnail(botAvatarUrl);
  if (category === 'all') {
    return embed.addFields(
      { name: '⚡ Lệnh nhanh', value: `${cmd('event')} Lịch bang · ${cmd('top')} Xếp hạng\n${cmd('class')} Lưu phái · ${cmd('stats')} Điểm của mình` },
      { name: '🍃 Thành viên', value: '`/profile set` Tạo hồ sơ · `/profile view` Xem hồ sơ' },
      { name: '⚔️ Điều hành trận', value: '`/event create` Lên lịch · `/team auto-balance` Chia đội' },
      { name: '👑 Bang Chủ', value: '`/setup init` Cài đặt bang · `/setup prefix` Đổi cách gọi Bổng' },
    );
  }

  const guides = {
    prefix: [
      `${cmd('help')} Xem sổ tay · Thêm \`member\`, \`officer\`, \`gm\` hoặc \`prefix\` để lọc`,
      `${cmd('ping')} Kiểm tra độ trễ`,
      `${cmd('class')} hoặc ${cmd('phai')} Xem lưu phái`,
      `${cmd('event')} hoặc ${cmd('lich')} Xem lịch bang`,
      `${cmd('profile')} Xem hồ sơ của mình hoặc tag bạn cùng bang để xem hồ sơ của họ`,
      `${cmd('stats')} Xem điểm và thứ hạng`,
      `${cmd('top')} hoặc ${cmd('rank')} Xem top 10 chuyên cần`,
      `${cmd('overview')} Bang Chủ xem tổng quan bang`,
      `${cmd('prefix')} Xem cách gọi Bổng · Bang Chủ thêm prefix mới phía sau để đổi`,
    ],
    member: [
      '`/profile set` Tạo hoặc sửa hồ sơ nhân vật',
      '`/profile view` Xem hồ sơ của mình hoặc bạn cùng bang',
      '`/class list` Xem các lưu phái',
      '`/event list` Tìm lịch trận và bảng điểm danh',
      '`/stats me` Xem điểm và thứ hạng của mình',
      '`/points leaderboard` Xem bảng xếp hạng',
      '`/points history` Xem lịch sử cộng trừ điểm',
    ],
    officer: [
      '`/event create` · `/event remind` Tạo lịch và nhắc cả bang',
      '`/event lock` · `/event result` Khóa điểm danh và chốt kết quả',
      '`/event checkin-voice` Chấm công và rà người vắng trước khi trừ điểm',
      '`/event pin-sheet` Ghim trận chính lên Google Sheets',
      '`/team init` · `/team auto-balance` Tạo tổ và chia đội',
      '`/team move` · `/team publish` Chuyển người và đăng đội hình',
      '`/class add` · `/class set-logo` · `/class toggle` Quản lý lưu phái',
      '`/points adjust` Thưởng, phạt hoặc đổi quà',
      '`/stats leader` Xem thống kê trận',
      '`/export excel` · `/export sync-sheet` Xuất Excel hoặc đồng bộ Sheets',
    ],
    gm: [
      '`/setup init` Khởi tạo bang và phân quyền',
      '`/setup prefix` Đổi cách gọi Bổng, mặc định là `boo`',
      '`/setup sheet` Kết nối Google Sheets',
      '`/points rules` · `/points new-season` Chỉnh quy tắc điểm và mở mùa mới',
      '`/overview` Xem tổng quan bang',
      '`/debug health` Kiểm tra kết nối và lỗi gần đây',
    ],
  };
  return embed.addFields({
    name: category === 'prefix' ? 'Gõ thẳng trong chat' : 'Chọn lệnh bằng dấu /',
    value: guides[category].join('\n'),
  });
}

export function buildHelpPage(prefix: string, category: HelpCategory, avatar?: string | null) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId('help:page')
    .setPlaceholder('Bạn muốn xem phần nào?')
    .addOptions(Object.entries(HELP_PAGES).map(([value, { label, emoji }]) => ({
      label, value, emoji: { name: emoji }, default: value === category,
    })));
  return {
    embeds: [buildHelpEmbed(prefix, category, avatar)],
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
  };
}

async function loadHelpPage(
  interaction: ChatInputCommandInteraction | StringSelectMenuInteraction,
  ctx: BotContext,
  category: HelpCategory,
) {
  const guildId = interaction.guildId!;
  const prefix = ctx.prefixCache
    ? await ctx.prefixCache.get(ctx.db, guildId)
    : (await fetchGuildRow(ctx.db, guildId))?.commandPrefix?.trim() || DEFAULT_COMMAND_PREFIX;
  return buildHelpPage(prefix, category, interaction.client.user?.displayAvatarURL?.());
}

export const helpSelectHandler: ComponentHandler<StringSelectMenuInteraction> = {
  prefix: 'help:',
  minTier: 'MEMBER',
  async execute(interaction, ctx) {
    // Never replace another member's public help card.
    if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
      await interaction.deferUpdate();
    } else {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    }
    const category = normalizeHelpCategory(interaction.values[0]);
    await interaction.editReply(await loadHelpPage(interaction, ctx, category));
  },
};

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
    const category = normalizeHelpCategory(interaction.options.getString('nhom'));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const page = await loadHelpPage(interaction, ctx, category);
    await interaction.editReply({ content: prefixChannelNotice(interaction), ...page });
  },
};
