import { and, eq } from 'drizzle-orm';
import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { memberProfiles, type GameClassRow, type MemberProfileRow } from '@nth/db';
import type { BotContext, SlashCommandModule } from '../types.js';
import {
  BONG_NGOO_ACCENT_COLOR,
  fetchGuildClasses,
  matchGuildClass,
  parseHexColor,
  respondClassAutocomplete,
  ROLE_BADGES,
} from './helpers.js';

const CLEAR_SECONDARY_KEYWORDS = new Set(['none', 'khong', 'không', '-', 'clear', 'xoa', 'xóa']);

function formatClassBadge(cls: GameClassRow | undefined): string {
  if (!cls) {
    return '*Chưa chọn*';
  }
  return `${cls.emojiMarkup} **${cls.nameVi}**`;
}

export function buildProfileCard(
  profile: Pick<MemberProfileRow, 'ign' | 'discordUserId' | 'combatPower' | 'updatedAt'>,
  primary?: GameClassRow,
  secondary?: GameClassRow,
  saved = false,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(parseHexColor(primary?.colorHex, BONG_NGOO_ACCENT_COLOR))
    .setAuthor({ name: primary ? `Hồ sơ bang  •  ${ROLE_BADGES[primary.roleGroup]}` : 'Hồ sơ bang' })
    .setTitle(profile.ign)
    .setDescription(`<@${profile.discordUserId}>  ·  ⚔️ **${profile.combatPower.toLocaleString('en-US')}** công lực`)
    .addFields(
      { name: 'Phái chính', value: formatClassBadge(primary), inline: true },
      { name: 'Phái phụ', value: formatClassBadge(secondary), inline: true },
    )
    .setFooter({ text: saved ? 'Bổng lưu xong rồi, hẹn gặp ở trận tới nha 🌸' : 'Bổng Ngoo  •  Cập nhật' })
    .setTimestamp(profile.updatedAt);
  if (primary?.logoUrl) embed.setThumbnail(primary.logoUrl);
  return embed;
}

async function handleProfileSet(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const userId = interaction.user.id;
  const rawIgn = interaction.options.getString('ign', true).trim();
  const rawPrimary = interaction.options.getString('primary_class', true);
  const combatPowerOption = interaction.options.getInteger('combat_power');
  const rawSecondary = interaction.options.getString('secondary_class');

  if (rawIgn.length === 0 || rawIgn.length > 40) {
    await interaction.reply({
      content: '⚠️ Đặt tên nhân vật từ 1 đến 40 ký tự giúp Bổng nha!',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (combatPowerOption !== null && combatPowerOption < 0) {
    await interaction.reply({
      content: '⚠️ Công lực phải từ 0 trở lên nha!',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const allClasses = await fetchGuildClasses(ctx.db, guildId, false);
  const activeClasses = allClasses.filter((cls) => cls.isActive);
  if (activeClasses.length === 0) {
    await interaction.editReply({
      content:
        '⚠️ Bang hội chưa có danh sách Lưu phái đang hoạt động. Nhờ Bang Chủ chạy `/setup init` trước nhé!',
    });
    return;
  }

  const primaryClass = matchGuildClass(activeClasses, rawPrimary);
  if (!primaryClass) {
    const validList = activeClasses.map((c) => `\`${c.code}\` (${c.nameVi})`).join(', ');
    await interaction.editReply({
      content: `⚠️ Không tìm thấy lưu phái chính \`${rawPrimary}\`.\nCác lưu phái đang mở: ${validList}`,
    });
    return;
  }

  const existingQuery = ctx.db
    .select()
    .from(memberProfiles)
    .where(and(eq(memberProfiles.guildId, guildId), eq(memberProfiles.discordUserId, userId)));
  const existingRows =
    typeof (existingQuery as { limit?: unknown }).limit === 'function'
      ? await existingQuery.limit(1)
      : await existingQuery;
  const existing = existingRows[0];

  let secondaryClass: GameClassRow | undefined;
  let secondaryClassId: string | null = existing?.secondaryClassId ?? null;

  if (rawSecondary !== null) {
    const trimmedSecondary = rawSecondary.trim();
    if (CLEAR_SECONDARY_KEYWORDS.has(trimmedSecondary.toLowerCase())) {
      secondaryClassId = null;
    } else {
      secondaryClass = matchGuildClass(activeClasses, trimmedSecondary);
      if (!secondaryClass) {
        const validList = activeClasses.map((c) => `\`${c.code}\` (${c.nameVi})`).join(', ');
        await interaction.editReply({
          content: `⚠️ Không tìm thấy lưu phái phụ \`${rawSecondary}\`.\nCác lưu phái đang mở: ${validList}`,
        });
        return;
      }
      if (secondaryClass.id === primaryClass.id) {
        await interaction.editReply({
          content: '⚠️ Lưu phái phụ không được trùng với lưu phái chính. Nếu muốn xóa phái phụ, hãy nhập `none`.',
        });
        return;
      }
      secondaryClassId = secondaryClass.id;
    }
  } else if (secondaryClassId) {
    if (secondaryClassId === primaryClass.id) {
      secondaryClassId = null;
    } else {
      secondaryClass = allClasses.find((c) => c.id === secondaryClassId);
    }
  }

  const combatPower = combatPowerOption ?? existing?.combatPower ?? 0;

  await ctx.db
    .insert(memberProfiles)
    .values({
      guildId,
      discordUserId: userId,
      ign: rawIgn,
      primaryClassId: primaryClass.id,
      secondaryClassId,
      combatPower,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [memberProfiles.guildId, memberProfiles.discordUserId],
      set: {
        ign: rawIgn,
        primaryClassId: primaryClass.id,
        secondaryClassId,
        combatPower,
        updatedAt: new Date(),
      },
    });

  const embed = buildProfileCard(
    { ign: rawIgn, discordUserId: userId, combatPower, updatedAt: new Date() },
    primaryClass, secondaryClass, true,
  );
  await interaction.editReply({ embeds: [embed] });
}

async function handleProfileView(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const targetUser = interaction.options.getUser('user') ?? interaction.user;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const query = ctx.db
    .select()
    .from(memberProfiles)
    .where(and(eq(memberProfiles.guildId, guildId), eq(memberProfiles.discordUserId, targetUser.id)));
  const rows =
    typeof (query as { limit?: unknown }).limit === 'function'
      ? await query.limit(1)
      : await query;
  const profile = rows[0];

  if (!profile) {
    await interaction.editReply({
      content: `🌸 <@${targetUser.id}> chưa có hồ sơ nè. Dùng \`/profile set\` để Bổng lưu tên, phái và công lực nha!`,
    });
    return;
  }

  const allClasses = await fetchGuildClasses(ctx.db, guildId, false);
  const primaryClass = allClasses.find((c) => c.id === profile.primaryClassId);
  const secondaryClass = allClasses.find((c) => c.id === profile.secondaryClassId);
  await interaction.editReply({ embeds: [buildProfileCard(profile, primaryClass, secondaryClass)] });
}

export const profileCommand: SlashCommandModule = {
  minTier: 'MEMBER',
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('Khai báo và xem hồ sơ nhân vật Nghịch Thủy Hàn (IGN, Lưu phái, Công lực)')
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Đăng ký hoặc cập nhật IGN, Lưu phái và Công lực của bạn')
        .addStringOption((opt) =>
          opt
            .setName('ign')
            .setDescription('Tên nhân vật trong game (tối đa 40 ký tự)')
            .setMinLength(1)
            .setMaxLength(40)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('primary_class')
            .setDescription('Lưu phái chính (chọn từ gợi ý hoặc nhập mã phái)')
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('combat_power')
            .setDescription('Tổng Công lực hiện tại (>= 0)')
            .setMinValue(0)
            .setMaxValue(10_000_000)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('secondary_class')
            .setDescription('Lưu phái phụ (tùy chọn, nhập "none" để xóa)')
            .setAutocomplete(true)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('Xem hồ sơ bang hội của bản thân hoặc thành viên khác')
        .addUserOption((opt) =>
          opt
            .setName('user')
            .setDescription('Thành viên muốn xem (bỏ trống để xem của bạn)')
            .setRequired(false),
        ),
    ),

  async autocomplete(interaction, ctx) {
    await respondClassAutocomplete(interaction, ctx.db, true);
  },

  async execute(interaction, ctx) {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'set') {
      await handleProfileSet(interaction, ctx);
      return;
    }
    if (subcommand === 'view') {
      await handleProfileView(interaction, ctx);
      return;
    }
    await interaction.reply({
      content: '⚠️ Lệnh con `/profile` không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
