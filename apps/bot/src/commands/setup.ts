import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { guilds, seedGuildDefaults } from '@nth/db';
import { DEFAULT_COMMAND_PREFIX, formatPrefixUsage } from '@nth/shared';
import { syncDefaultApplicationEmojis } from '../services/emoji-sync.service.js';
import { prefixChannelNotice, updateGuildCommandPrefix } from '../services/prefix.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR, fetchGuildRow, toAppEmojiManager } from './helpers.js';

const DEFAULT_ICONS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../assets/class-icons',
);
const GOOGLE_SHEET_ID_REGEX = /^[a-zA-Z0-9_-]{15,128}$/;

/**
 * Extract a Google Spreadsheet ID from either a full docs.google.com/spreadsheets/d/<ID> URL
 * or a raw Spreadsheet ID, returning null for invalid inputs.
 */
export function extractGoogleSheetId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }

  const maybeUrl =
    /^https?:\/\//i.test(trimmed)
      ? trimmed
      : trimmed.toLowerCase().startsWith('docs.google.com/')
        ? `https://${trimmed}`
        : null;

  if (maybeUrl) {
    try {
      const parsed = new URL(maybeUrl);
      if (parsed.hostname.toLowerCase() !== 'docs.google.com') {
        return null;
      }
      const match = parsed.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9_-]{15,128})(?:\/|$)/);
      return match?.[1] ?? null;
    } catch {
      return null;
    }
  }

  if (!GOOGLE_SHEET_ID_REGEX.test(trimmed) || !/[a-zA-Z0-9]/.test(trimmed)) {
    return null;
  }

  return trimmed;
}

function formatMentionOrUnset(id: string | null | undefined, kind: 'role' | 'channel'): string {
  if (!id) {
    return '*Chưa gán*';
  }
  return kind === 'role' ? `<@&${id}>` : `<#${id}>`;
}

async function handleSetupInit(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const guildName = interaction.guild?.name ?? 'Bang Hội Nghịch Thủy Hàn';

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  await seedGuildDefaults(ctx.db, guildId, guildName);

  const gmRole = interaction.options.getRole('guild_master_role');
  const officerRole = interaction.options.getRole('officer_role');
  const memberRole = interaction.options.getRole('member_role');
  const eventChannel = interaction.options.getChannel('event_channel');
  const welcomeChannel = interaction.options.getChannel('welcome_channel');

  const patch: Partial<typeof guilds.$inferInsert> = {};
  if (gmRole) patch.guildMasterRoleId = gmRole.id;
  if (officerRole) patch.officerRoleId = officerRole.id;
  if (memberRole) patch.memberRoleId = memberRole.id;
  if (eventChannel) patch.defaultEventChannelId = eventChannel.id;
  if (welcomeChannel) patch.welcomeChannelId = welcomeChannel.id;

  if (Object.keys(patch).length > 0) {
    await ctx.db.update(guilds).set(patch).where(eq(guilds.guildId, guildId));
  }

  const savedGuild = await fetchGuildRow(ctx.db, guildId);

  let emojiSummary = '⚠️ Chưa truy cập được Application Emojis từ Discord Client.';
  const appEmojis = interaction.client.application?.emojis;
  if (appEmojis) {
    try {
      const iconsDir = ctx.iconsDir ?? DEFAULT_ICONS_DIR;
      const syncResult = await syncDefaultApplicationEmojis(
        toAppEmojiManager(appEmojis),
        ctx.db,
        guildId,
        iconsDir,
        ctx.logger,
      );
      emojiSummary = `Tạo mới: **${syncResult.created}** • Tái sử dụng: **${syncResult.reused}** • Bỏ qua: **${syncResult.skipped}**`;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger.warn(
        { correlationId: interaction.id, guildId, err: message },
        'Failed to sync default application emojis during /setup init',
      );
      emojiSummary = `⚠️ Đồng bộ logo gặp lỗi: \`${message.slice(0, 120)}\``;
    }
  }

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle('🌸 Bổng Ngoo — Khởi Tạo Bang Hội Hoàn Tất')
    .setDescription(
      `Đã thiết lập dữ liệu mặc định và 10 lưu phái Nghịch Thủy Hàn cho **${guildName}**.`,
    )
    .addFields(
      {
        name: 'Kỳ tích điểm hiện tại',
        value: `\`${savedGuild?.activeSeasonKey ?? 'Hiện tại'}\` (UTC+7)`,
        inline: true,
      },
      {
        name: 'Prefix gọi bot',
        value: `\`${savedGuild?.commandPrefix ?? DEFAULT_COMMAND_PREFIX}\` *(đổi bằng \`/setup prefix\`)*`,
        inline: true,
      },
      {
        name: 'Logo Lưu Phái (App Emojis)',
        value: emojiSummary,
        inline: false,
      },
      {
        name: 'Phân quyền 3 cấp',
        value: [
          `• Bang Chủ: ${formatMentionOrUnset(savedGuild?.guildMasterRoleId, 'role')}`,
          `• Officer / Leader: ${formatMentionOrUnset(savedGuild?.officerRoleId, 'role')}`,
          `• Thành viên: ${formatMentionOrUnset(savedGuild?.memberRoleId, 'role')}`,
        ].join('\n'),
        inline: false,
      },
      {
        name: 'Kênh mặc định',
        value: [
          `• Kênh Bang Chiến / Sự kiện: ${formatMentionOrUnset(savedGuild?.defaultEventChannelId, 'channel')}`,
          `• Kênh chào thành viên mới: ${formatMentionOrUnset(savedGuild?.welcomeChannelId, 'channel')}`,
        ].join('\n'),
        inline: false,
      },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Dùng /class list để xem 10 lưu phái' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

async function handleSetupSheet(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const guildName = interaction.guild?.name ?? 'Bang Hội Nghịch Thủy Hàn';
  const rawInput = interaction.options.getString('url_or_id', true);
  const enabled = interaction.options.getBoolean('enabled') ?? true;

  const sheetId = extractGoogleSheetId(rawInput);
  if (!sheetId) {
    await interaction.reply({
      content:
        '⚠️ Link hoặc ID Google Sheet không hợp lệ. Vui lòng dán link dạng `https://docs.google.com/spreadsheets/d/<ID>/edit` hoặc chỉ riêng `<ID>`.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const existingGuild = await fetchGuildRow(ctx.db, guildId);
  if (!existingGuild) {
    await seedGuildDefaults(ctx.db, guildId, guildName);
  }

  await ctx.db
    .update(guilds)
    .set({
      googleSheetId: sheetId,
      sheetSyncEnabled: enabled,
    })
    .where(eq(guilds.guildId, guildId));

  if (enabled) {
    ctx.sheetsSync?.schedule(guildId);
  }

  const serviceEmail = ctx.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const shareInstruction = serviceEmail
    ? `1. Mở file Google Sheet ở link bên dưới.\n2. Bấm nút **Chia sẻ (Share)**.\n3. Thêm email Service Account sau với quyền **Người chỉnh sửa (Editor)**:\n\`${serviceEmail}\``
    : '⚠️ Biến môi trường `GOOGLE_SERVICE_ACCOUNT_EMAIL` chưa được cấu hình trong `.env`. Hãy cấu hình Service Account rồi chia sẻ file Sheet với quyền **Editor**.';

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle('📊 Bổng Ngoo — Liên Kết Google Sheets (Excel Online)')
    .addFields(
      {
        name: 'Spreadsheet ID',
        value: `\`${sheetId}\``,
        inline: true,
      },
      {
        name: 'Trạng thái đồng bộ',
        value: enabled ? '🟢 Đang bật (Realtime debounce 4s)' : '⏸️ Đang tạm tắt',
        inline: true,
      },
      {
        name: 'Link mở nhanh',
        value: `https://docs.google.com/spreadsheets/d/${sheetId}/edit`,
        inline: false,
      },
      {
        name: 'Hướng dẫn cấp quyền cho Bot',
        value: shareInstruction,
        inline: false,
      },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Chỉ Bang Chủ mới thấy cấu hình này' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

async function handleSetupPrefix(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const guildName = interaction.guild?.name ?? 'Bang Hội Nghịch Thủy Hàn';
  const rawPrefix = interaction.options.getString('prefix', true);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const result = await updateGuildCommandPrefix(
    ctx.db,
    guildId,
    guildName,
    rawPrefix,
    ctx.prefixCache,
  );

  if (!result.ok) {
    await interaction.editReply({
      content: `⚠️ ${result.error}`,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle('🌸 Bổng Ngoo — Đã Cập Nhật Prefix Gọi Bot')
    .setDescription(
      `Prefix của **${guildName}** đã được đổi từ \`${result.previousPrefix}\` sang \`${result.prefix}\`.`,
    )
    .addFields(
      {
        name: 'Ví dụ gọi nhanh',
        value: [
          `• \`${result.prefix}\` — Gọi Bổng Ngoo chào`,
          `• \`${formatPrefixUsage(result.prefix, 'help')}\` — Xem toàn bộ lệnh`,
          `• \`${formatPrefixUsage(result.prefix, 'class')}\` — Xem 10 lưu phái`,
          `• \`${formatPrefixUsage(result.prefix, 'event')}\` — Xem lịch Bang Chiến`,
        ].join('\n'),
        inline: false,
      },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Đã lưu prefix cho server này' })
    .setTimestamp();

  await interaction.editReply({ content: prefixChannelNotice(interaction), embeds: [embed] });
}

export const setupCommand: SlashCommandModule = {
  minTier: 'GUILD_MASTER',
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Cấu hình bang hội, phân quyền 3 cấp và liên kết Google Sheets (Bang Chủ)')
    .addSubcommand((sub) =>
      sub
        .setName('init')
        .setDescription('Khởi tạo bang hội, 10 lưu phái mặc định và đồng bộ logo Application Emojis')
        .addRoleOption((opt) =>
          opt
            .setName('guild_master_role')
            .setDescription('Role Bang Chủ (toàn quyền hệ thống)')
            .setRequired(false),
        )
        .addRoleOption((opt) =>
          opt
            .setName('officer_role')
            .setDescription('Role Officer / Leader (tạo lịch, xếp team, chấm công)')
            .setRequired(false),
        )
        .addRoleOption((opt) =>
          opt
            .setName('member_role')
            .setDescription('Role Thành viên chính thức của bang')
            .setRequired(false),
        )
        .addChannelOption((opt) =>
          opt
            .setName('event_channel')
            .setDescription('Kênh mặc định đăng bảng điểm danh Bang Chiến / Scrim')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false),
        )
        .addChannelOption((opt) =>
          opt
            .setName('welcome_channel')
            .setDescription('Kênh chào đón thành viên mới vào bang')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('sheet')
        .setDescription('Gắn Google Sheet (Excel Online) để đồng bộ điểm danh và tích điểm')
        .addStringOption((opt) =>
          opt
            .setName('url_or_id')
            .setDescription('Link Google Sheets hoặc Spreadsheet ID')
            .setRequired(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('enabled')
            .setDescription('Bật hay tạm tắt đồng bộ tự động (mặc định: bật)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('prefix')
        .setDescription('Đổi prefix gọi nhanh Bổng Ngoo trên server (mặc định: boo)')
        .addStringOption((opt) =>
          opt
            .setName('prefix')
            .setDescription('Prefix mới (1-10 ký tự, không khoảng trắng, vd: boo, !, n!)')
            .setMinLength(1)
            .setMaxLength(10)
            .setRequired(true),
        ),
    ),

  async execute(interaction, ctx) {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'init') {
      await handleSetupInit(interaction, ctx);
      return;
    }
    if (subcommand === 'sheet') {
      await handleSetupSheet(interaction, ctx);
      return;
    }
    if (subcommand === 'prefix') {
      await handleSetupPrefix(interaction, ctx);
      return;
    }
    await interaction.reply({
      content: '⚠️ Lệnh con `/setup` không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
