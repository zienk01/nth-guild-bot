import { and, eq } from 'drizzle-orm';
import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { gameClasses, type GameClassRow } from '@nth/db';
import { chunkEmbedLines, type RoleGroup } from '@nth/shared';
import { checkInteractionTier, replyRbacDenied } from '../events/interactionCreate.js';
import { replaceClassLogo } from '../services/emoji-sync.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import {
  BONG_NGOO_ACCENT_COLOR,
  fetchGuildClasses,
  fetchGuildRow,
  parseHexColor,
  respondClassAutocomplete,
  toAppEmojiManager,
} from './helpers.js';

const CLASS_CODE_REGEX = /^[a-z0-9_]{2,20}$/;
const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
const ALLOWED_LOGO_CONTENT_TYPES = new Set(['image/png', 'image/webp', 'image/jpeg']);
const MAX_LOGO_UPLOAD_BYTES = 4 * 1024 * 1024;

export function buildClassListEmbed(classes: readonly GameClassRow[]): EmbedBuilder {
  const lines = classes.map(
    (cls) =>
      `${cls.emojiMarkup} **${cls.nameVi}** (\`${cls.code}\`) — \`${cls.roleGroup}\` — ${
        cls.isActive ? '✅ Đang bật' : '⏸️ Đang ẩn'
      }`,
  );
  const chunks = chunkEmbedLines(lines, 1000);

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`⚔️ Danh Sách Lưu Phái Bang Hội (${classes.length})`)
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Dùng /class set-logo để đổi logo từng phái' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name: chunks.length === 1 ? 'Lưu phái hiện có' : `Lưu phái (Phần ${idx + 1})`,
      value: chunk,
      inline: false,
    });
  });

  return embed;
}

async function handleClassList(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const classes = await fetchGuildClasses(ctx.db, guildId, false);
  if (classes.length === 0) {
    await interaction.editReply({
      content:
        '⚠️ Bang hội chưa có lưu phái nào. Nhờ Bang Chủ chạy `/setup init` để khởi tạo 10 lưu phái Nghịch Thủy Hàn nhé!',
    });
    return;
  }

  await interaction.editReply({ embeds: [buildClassListEmbed(classes)] });
}

async function handleClassAdd(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const code = interaction.options.getString('code', true).trim();
  const nameVi = interaction.options.getString('name_vi', true).trim();
  const roleGroup = interaction.options.getString('role_group', true) as RoleGroup;
  const colorHex = interaction.options.getString('color_hex')?.trim() ?? '#C89B3C';
  const fallbackEmoji = interaction.options.getString('fallback_emoji')?.trim() || '⚔️';

  if (!CLASS_CODE_REGEX.test(code)) {
    await interaction.reply({
      content:
        '⚠️ Mã lưu phái `code` chỉ được dùng chữ thường, số hoặc dấu gạch dưới (`^[a-z0-9_]{2,20}$`), ví dụ `thieu_lam`.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (nameVi.length === 0 || nameVi.length > 40) {
    await interaction.reply({
      content: '⚠️ Tên hiển thị tiếng Việt (`name_vi`) phải từ 1 đến 40 ký tự.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!HEX_COLOR_REGEX.test(colorHex)) {
    await interaction.reply({
      content: '⚠️ Mã màu `color_hex` phải đúng định dạng `#RRGGBB`, ví dụ `#C89B3C`.',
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

  const existingClasses = await fetchGuildClasses(ctx.db, guildId, false);
  if (existingClasses.some((cls) => cls.code === code)) {
    await interaction.editReply({
      content: `⚠️ Lưu phái mã \`${code}\` đã tồn tại trong bang rồi.`,
    });
    return;
  }

  const maxOrder = existingClasses.reduce((max, cls) => Math.max(max, cls.sortOrder), 0);

  await ctx.db.insert(gameClasses).values({
    guildId,
    code,
    nameVi,
    roleGroup,
    emojiMarkup: fallbackEmoji,
    colorHex: colorHex.toUpperCase(),
    sortOrder: maxOrder + 1,
    isActive: true,
  });

  const embed = new EmbedBuilder()
    .setColor(parseHexColor(colorHex))
    .setTitle('✅ Đã Thêm Lưu Phái Mới')
    .addFields(
      { name: 'Lưu phái', value: `${fallbackEmoji} **${nameVi}** (\`${code}\`)`, inline: true },
      { name: 'Nhóm vai trò', value: `\`${roleGroup}\``, inline: true },
      { name: 'Màu nhận diện', value: `\`${colorHex.toUpperCase()}\``, inline: true },
    )
    .setFooter({ text: 'Dùng /class set-logo để tải ảnh logo PNG/WebP riêng cho phái này' });

  await interaction.editReply({ embeds: [embed] });
}

async function handleClassSetLogo(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const code = interaction.options.getString('code', true).trim().toLowerCase();
  const attachment = interaction.options.getAttachment('logo', true);

  const mimeType = attachment.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_LOGO_CONTENT_TYPES.has(mimeType)) {
    await interaction.reply({
      content:
        '⚠️ Định dạng ảnh không hợp lệ. Chỉ chấp nhận ảnh `PNG`, `WebP` hoặc `JPEG` (`image/png`, `image/webp`, `image/jpeg`).',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (attachment.size <= 0 || attachment.size > MAX_LOGO_UPLOAD_BYTES) {
    await interaction.reply({
      content: '⚠️ Kích thước ảnh phải lớn hơn 0 và tối đa **4 MB**.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const existingClasses = await fetchGuildClasses(ctx.db, guildId, false);
  const targetClass = existingClasses.find((cls) => cls.code === code);
  if (!targetClass) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy lưu phái mã \`${code}\` trong bang hội.`,
    });
    return;
  }

  const appEmojis = interaction.client.application?.emojis;
  if (!appEmojis) {
    await interaction.editReply({
      content: '⚠️ Không truy cập được Discord Application Emojis lúc này.',
    });
    return;
  }

  const response = await fetch(attachment.url);
  if (!response.ok) {
    await interaction.editReply({
      content: `⚠️ Không thể tải ảnh từ Discord CDN (HTTP ${response.status}).`,
    });
    return;
  }

  const imageBuffer = Buffer.from(await response.arrayBuffer());
  if (imageBuffer.byteLength === 0 || imageBuffer.byteLength > MAX_LOGO_UPLOAD_BYTES) {
    await interaction.editReply({
      content: '⚠️ Dữ liệu ảnh tải về không hợp lệ hoặc vượt quá 4 MB.',
    });
    return;
  }

  const replaced = await replaceClassLogo(
    toAppEmojiManager(appEmojis),
    ctx.db,
    guildId,
    code,
    imageBuffer,
    ctx.logger,
  );

  const embed = new EmbedBuilder()
    .setColor(parseHexColor(targetClass.colorHex))
    .setTitle('🎨 Đã Cập Nhật Logo Lưu Phái')
    .setDescription(
      `Logo cho **${targetClass.nameVi}** (\`${code}\`) đã được tối ưu 128×128 PNG và đồng bộ lên Discord Application Emojis.`,
    )
    .addFields(
      { name: 'Emoji mới', value: `${replaced.emojiMarkup} \`${replaced.emojiMarkup}\``, inline: true },
      { name: 'App Emoji ID', value: `\`${replaced.appEmojiId}\``, inline: true },
    )
    .setThumbnail(replaced.logoUrl)
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Logo mới sẽ hiển thị ngay trong điểm danh & hồ sơ' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

async function handleClassToggle(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const code = interaction.options.getString('code', true).trim().toLowerCase();
  const active = interaction.options.getBoolean('active', true);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const updated = await ctx.db
    .update(gameClasses)
    .set({ isActive: active })
    .where(and(eq(gameClasses.guildId, guildId), eq(gameClasses.code, code)))
    .returning();

  const row = updated[0];
  if (!row) {
    await interaction.editReply({
      content: `⚠️ Không tìm thấy lưu phái mã \`${code}\` trong bang hội.`,
    });
    return;
  }

  await interaction.editReply({
    content: `${row.emojiMarkup} Lưu phái **${row.nameVi}** (\`${row.code}\`) đã được chuyển sang trạng thái ${
      active ? '✅ **Đang bật**' : '⏸️ **Đang ẩn**'
    }.`,
  });
}

export const classCommand: SlashCommandModule = {
  minTier: 'MEMBER',
  data: new SlashCommandBuilder()
    .setName('class')
    .setDescription('Quản lý danh sách và logo Lưu Phái Nghịch Thủy Hàn')
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('Xem toàn bộ lưu phái và emoji hiện tại của bang'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Thêm lưu phái mới (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('code')
            .setDescription('Mã phái viết thường không dấu (vd: thieu_lam)')
            .setMinLength(2)
            .setMaxLength(20)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('name_vi')
            .setDescription('Tên hiển thị tiếng Việt (vd: Thiếu Lâm)')
            .setMinLength(1)
            .setMaxLength(40)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('role_group')
            .setDescription('Nhóm vai trò trong tổ đội Bang Chiến')
            .addChoices(
              { name: 'Tank (Chống chịu)', value: 'TANK' },
              { name: 'Melee DPS (Cận chiến)', value: 'MELEE_DPS' },
              { name: 'Ranged DPS (Đánh xa)', value: 'RANGED_DPS' },
              { name: 'Assassin (Sát thủ)', value: 'ASSASSIN' },
              { name: 'Healer (Hồi máu)', value: 'HEALER' },
              { name: 'Flex (Đa năng)', value: 'FLEX' },
            )
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('color_hex')
            .setDescription('Mã màu hex #RRGGBB (mặc định #C89B3C)')
            .setMinLength(7)
            .setMaxLength(7)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('fallback_emoji')
            .setDescription('Emoji dự phòng khi chưa upload ảnh logo (mặc định ⚔️)')
            .setMaxLength(16)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('set-logo')
        .setDescription('Tải ảnh PNG/WebP/JPG để thay logo riêng cho lưu phái (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('code')
            .setDescription('Mã lưu phái cần thay logo')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addAttachmentOption((opt) =>
          opt
            .setName('logo')
            .setDescription('Ảnh PNG, WebP hoặc JPEG (tối đa 4 MB)')
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Bật hoặc ẩn một lưu phái trong bang (Officer)')
        .addStringOption((opt) =>
          opt
            .setName('code')
            .setDescription('Mã lưu phái cần bật/ẩn')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('active')
            .setDescription('true = Bật hiển thị, false = Ẩn tạm thời')
            .setRequired(true),
        ),
    ),

  async autocomplete(interaction, ctx) {
    await respondClassAutocomplete(interaction, ctx.db, false);
  },

  async execute(interaction, ctx) {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'list') {
      await handleClassList(interaction, ctx);
      return;
    }

    const { allowed, actualTier } = await checkInteractionTier(interaction, ctx, 'OFFICER');
    if (!allowed) {
      await replyRbacDenied(interaction, 'OFFICER', actualTier, ctx, `cmd:class:${subcommand}`);
      return;
    }

    if (subcommand === 'add') {
      await handleClassAdd(interaction, ctx);
      return;
    }
    if (subcommand === 'set-logo') {
      await handleClassSetLogo(interaction, ctx);
      return;
    }
    if (subcommand === 'toggle') {
      await handleClassToggle(interaction, ctx);
      return;
    }

    await interaction.reply({
      content: '⚠️ Lệnh con `/class` không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
