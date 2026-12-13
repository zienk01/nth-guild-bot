import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { DEFAULT_POINT_RULES } from '@nth/db';
import { chunkEmbedLines, type LedgerCategory, type PointRules } from '@nth/shared';
import { checkInteractionTier, replyRbacDenied } from '../events/interactionCreate.js';
import {
  adjustMemberPoints,
  getMemberPointHistory,
  getSeasonLeaderboard,
  rolloverSeason,
  updateGuildPointRules,
} from '../services/points.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR, fetchGuildRow } from './helpers.js';

const CATEGORY_LABELS: Record<LedgerCategory, string> = {
  BANG_CHIEN: '⚔️ Bang Chiến',
  SCRIM: '🛡️ Scrim',
  BENCH: '🪑 Dự bị',
  NO_SHOW: '❌ No-Show',
  BONUS: '🎁 Thưởng',
  PENALTY: '⚠️ Phạt',
  ADJUST: '🔧 Điều chỉnh',
  REDEEM: '🛍️ Đổi quà',
  CARRY_OVER: '🔁 Kết chuyển mùa',
};

function formatSignedDelta(delta: number): string {
  return delta >= 0 ? `+${delta}` : `${delta}`;
}

function formatRulesFieldValue(rules: PointRules): string {
  return [
    `• Bang Chiến: **+${rules.bangChien}**`,
    `• Scrim / Phó bản: **+${rules.scrim}**`,
    `• Dự bị (Bench): **+${rules.bench}**`,
    `• Vắng có phép (Excused): **${formatSignedDelta(rules.excused)}**`,
    `• Vắng không phép (No-Show): **${formatSignedDelta(rules.noShow)}**`,
  ].join('\n');
}

async function handlePointsAdjust(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const targetUser = interaction.options.getUser('user', true);
  const delta = interaction.options.getInteger('delta', true);
  const type = interaction.options.getString('type', true) as 'BONUS' | 'PENALTY' | 'REDEEM';
  const reason = interaction.options.getString('reason', true).trim();

  if (!Number.isInteger(delta) || delta === 0) {
    await interaction.reply({
      content: '⚠️ Số điểm (`delta`) phải là số nguyên khác `0`.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!reason || reason.length > 200) {
    await interaction.reply({
      content: '⚠️ Lý do điều chỉnh điểm phải từ 1 đến 200 ký tự.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let result;
  try {
    result = await adjustMemberPoints(ctx.db, {
      guildId,
      discordUserId: targetUser.id,
      deltaPoints: delta,
      category: type,
      reason,
      grantedBy: interaction.user.id,
    });
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  ctx.sheetsSync?.schedule(guildId);

  const appliedDelta = type === 'BONUS' ? Math.abs(delta) : -Math.abs(delta);
  const embed = new EmbedBuilder()
    .setColor(type === 'BONUS' ? 0x22c55e : type === 'REDEEM' ? 0x3b82f6 : 0xef4444)
    .setTitle('📒 Đã Ghi Nhận Sổ Cái Điểm Bang Hội')
    .setDescription(`Thành viên: <@${targetUser.id}> • Mùa giải: \`${result.seasonKey}\``)
    .addFields(
      { name: 'Phân loại', value: CATEGORY_LABELS[type], inline: true },
      { name: 'Biến động', value: `\`${formatSignedDelta(appliedDelta)}\` điểm`, inline: true },
      { name: 'Lý do', value: reason, inline: false },
      {
        name: 'Điểm chuyên cần',
        value: `**${result.newEarnedPoints}** điểm`,
        inline: true,
      },
      {
        name: 'Số dư đổi quà',
        value: `**${result.newSpendablePoints}** điểm`,
        inline: true,
      },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Sổ cái bất biến (Append-only Ledger)' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

async function handlePointsLeaderboard(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const seasonOpt = interaction.options.getString('season')?.trim() || undefined;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildRow = await fetchGuildRow(ctx.db, guildId);
  if (!guildRow && !seasonOpt) {
    await interaction.editReply({
      content: '⚠️ Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước nhé!',
    });
    return;
  }

  const targetSeason = seasonOpt ?? guildRow!.activeSeasonKey;
  const rows = await getSeasonLeaderboard(ctx.db, guildId, targetSeason);

  if (rows.length === 0) {
    await interaction.editReply({
      content: `📭 Chưa có dữ liệu điểm nào cho mùa giải \`${targetSeason}\`.`,
    });
    return;
  }

  const lines = rows.slice(0, 50).map((row, idx) => {
    const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `**#${idx + 1}**`;
    const name = row.ign ? `**${row.ign}** (<@${row.discordUserId}>)` : `<@${row.discordUserId}>`;
    return `${medal} ${name} — Điểm chuyên cần: **${row.earnedPoints}** • Số dư đổi quà: **${row.spendablePoints}**`;
  });

  const chunks = chunkEmbedLines(lines, 950).slice(0, 5);
  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`🏆 Bảng Xếp Hạng Điểm Bang Hội — Mùa ${targetSeason}`)
    .setDescription(
      `Tổng thành viên có phát sinh điểm: **${rows.length}** • Sắp xếp theo **Điểm chuyên cần** giảm dần.`,
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Chuyên cần tách biệt Số dư đổi quà' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name:
        chunks.length === 1
          ? 'Bảng xếp hạng'
          : `Bảng xếp hạng (${idx + 1}/${chunks.length})`,
      value: chunk,
      inline: false,
    });
  });

  await interaction.editReply({ embeds: [embed] });
}

async function handlePointsHistory(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const targetUser = interaction.options.getUser('user') ?? interaction.user;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let history;
  try {
    history = await getMemberPointHistory(ctx.db, guildId, targetUser.id, 15);
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  const lines =
    history.entries.length > 0
      ? history.entries.map((entry) => {
          const unix = Math.floor(entry.createdAt.getTime() / 1000);
          const label = CATEGORY_LABELS[entry.category] ?? entry.category;
          const reasonText = entry.reason ? ` — *${entry.reason.slice(0, 70)}*` : '';
          return `\`${formatSignedDelta(entry.deltaPoints)}\` • ${label} [\`${entry.seasonKey}\`] (<t:${unix}:R>)${reasonText}`;
        })
      : ['*Chưa có giao dịch điểm nào được ghi nhận.*'];

  const chunks = chunkEmbedLines(lines, 950).slice(0, 5);
  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle('📜 Lịch Sử Điểm Thành Viên')
    .setDescription(
      [
        `Thành viên: <@${targetUser.id}> • Mùa hiện tại: \`${history.seasonKey}\``,
        `🏅 **Điểm chuyên cần:** **${history.balance.earnedPoints}** • 🎁 **Số dư đổi quà:** **${history.balance.spendablePoints}**`,
      ].join('\n'),
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Tối đa 15 giao dịch gần nhất' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name:
        chunks.length === 1
          ? '15 biến động gần nhất'
          : `Biến động gần nhất (${idx + 1}/${chunks.length})`,
      value: chunk,
      inline: false,
    });
  });

  await interaction.editReply({ embeds: [embed] });
}

async function handlePointsRules(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const bangChien = interaction.options.getInteger('bang_chien');
  const scrim = interaction.options.getInteger('scrim');
  const bench = interaction.options.getInteger('bench');
  const excused = interaction.options.getInteger('excused');
  const noShow = interaction.options.getInteger('no_show');

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const hasUpdates =
    bangChien !== null ||
    scrim !== null ||
    bench !== null ||
    excused !== null ||
    noShow !== null;

  if (!hasUpdates) {
    const guildRow = await fetchGuildRow(ctx.db, guildId);
    if (!guildRow) {
      await interaction.editReply({
        content: '⚠️ Bang hội chưa chạy `/setup init`. Hãy khởi tạo bang trước nhé!',
      });
      return;
    }
    const currentRules = guildRow.pointRules ?? DEFAULT_POINT_RULES;
    const embed = new EmbedBuilder()
      .setColor(BONG_NGOO_ACCENT_COLOR)
      .setTitle('⚙️ Quy Tắc Tính Điểm Hiện Tại')
      .setDescription(formatRulesFieldValue(currentRules))
      .setFooter({ text: 'Truyền ít nhất 1 tham số để cập nhật quy tắc điểm' })
      .setTimestamp();
    await interaction.editReply({ embeds: [embed] });
    return;
  }

  let updatedRules: PointRules;
  try {
    updatedRules = await updateGuildPointRules(ctx.db, guildId, {
      ...(bangChien !== null ? { bangChien } : {}),
      ...(scrim !== null ? { scrim } : {}),
      ...(bench !== null ? { bench } : {}),
      ...(excused !== null ? { excused } : {}),
      ...(noShow !== null ? { noShow } : {}),
    });
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  ctx.sheetsSync?.schedule(guildId);

  const embed = new EmbedBuilder()
    .setColor(0x22c55e)
    .setTitle('✅ Đã Cập Nhật Quy Tắc Điểm Bang Hội')
    .setDescription(formatRulesFieldValue(updatedRules))
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Áp dụng cho các lần chấm công tiếp theo' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

async function handlePointsNewSeason(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const seasonKey = interaction.options.getString('season_key', true).trim();
  const resetBalance = interaction.options.getBoolean('reset_balance') ?? false;

  if (!seasonKey || seasonKey.length > 32) {
    await interaction.reply({
      content: '⚠️ Mã mùa giải (`season_key`) phải từ 1 đến 32 ký tự (vd: `2027-01`).',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let result;
  try {
    result = await rolloverSeason(ctx.db, {
      guildId,
      newSeasonKey: seasonKey,
      resetBalance,
      guildMasterId: interaction.user.id,
    });
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  ctx.sheetsSync?.schedule(guildId);

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle('🗓️ Đã Chốt Sổ & Chuyển Sang Mùa Giải Mới')
    .addFields(
      { name: 'Mùa cũ', value: `\`${result.previousSeason}\``, inline: true },
      { name: 'Mùa mới', value: `\`${result.newSeason}\``, inline: true },
      {
        name: 'Chế độ số dư đổi quà',
        value: resetBalance
          ? '🔄 Reset toàn bộ về `0`'
          : `🔁 Kết chuyển số dư dương (**${result.carriedUsers}** thành viên)`,
        inline: false,
      },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Điểm chuyên cần mùa mới bắt đầu lại từ 0' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

export const pointsCommand: SlashCommandModule = {
  minTier: 'MEMBER',
  data: new SlashCommandBuilder()
    .setName('points')
    .setDescription('Quản lý và tra cứu điểm chuyên cần, đổi quà & mùa giải Bang hội')
    .addSubcommand((sub) =>
      sub
        .setName('adjust')
        .setDescription('Thưởng, phạt hoặc ghi nhận đổi quà cho thành viên (Officer)')
        .addUserOption((opt) =>
          opt
            .setName('user')
            .setDescription('Thành viên cần điều chỉnh điểm')
            .setRequired(true),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('delta')
            .setDescription('Số điểm thay đổi (số nguyên khác 0)')
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('type')
            .setDescription('Loại giao dịch điểm')
            .addChoices(
              { name: '🎁 Thưởng (BONUS)', value: 'BONUS' },
              { name: '⚠️ Phạt (PENALTY)', value: 'PENALTY' },
              { name: '🛍️ Đổi quà (REDEEM)', value: 'REDEEM' },
            )
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('reason')
            .setDescription('Lý do thưởng / phạt / đổi quà')
            .setMinLength(1)
            .setMaxLength(200)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('leaderboard')
        .setDescription('Xem bảng xếp hạng điểm chuyên cần & số dư đổi quà')
        .addStringOption((opt) =>
          opt
            .setName('season')
            .setDescription('Mã mùa giải cần xem (mặc định mùa hiện tại, vd: 2026-12)')
            .setMaxLength(32)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('history')
        .setDescription('Xem 15 biến động điểm gần nhất của bản thân hoặc thành viên khác')
        .addUserOption((opt) =>
          opt
            .setName('user')
            .setDescription('Thành viên cần xem (bỏ trống để xem của bạn)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rules')
        .setDescription('Xem hoặc cấu hình mức điểm thưởng/phạt cho từng hoạt động (Bang Chủ)')
        .addIntegerOption((opt) =>
          opt
            .setName('bang_chien')
            .setDescription('Điểm tham gia Bang Chiến (>= 0)')
            .setMinValue(0)
            .setMaxValue(1000)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('scrim')
            .setDescription('Điểm tham gia Scrim / Phó bản (>= 0)')
            .setMinValue(0)
            .setMaxValue(1000)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('bench')
            .setDescription('Điểm Dự bị (Bench) có mặt trong Voice (>= 0)')
            .setMinValue(0)
            .setMaxValue(1000)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('excused')
            .setDescription('Điểm khi xin vắng có phép (mặc định 0)')
            .setMinValue(-1000)
            .setMaxValue(1000)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('no_show')
            .setDescription('Điểm trừ khi vắng không phép (số âm, vd: -5)')
            .setMinValue(-1000)
            .setMaxValue(0)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('new-season')
        .setDescription('Chốt mùa giải hiện tại và mở mùa mới (Bang Chủ)')
        .addStringOption((opt) =>
          opt
            .setName('season_key')
            .setDescription('Mã mùa giải mới (vd: 2027-01)')
            .setMinLength(1)
            .setMaxLength(32)
            .setRequired(true),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('reset_balance')
            .setDescription('true = Reset số dư đổi quà về 0; false = Kết chuyển số dư (mặc định false)')
            .setRequired(false),
        ),
    ),

  async execute(interaction, ctx) {
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'leaderboard') {
      await handlePointsLeaderboard(interaction, ctx);
      return;
    }
    if (subcommand === 'history') {
      await handlePointsHistory(interaction, ctx);
      return;
    }

    if (subcommand === 'adjust') {
      const { allowed, actualTier } = await checkInteractionTier(interaction, ctx, 'OFFICER');
      if (!allowed) {
        await replyRbacDenied(interaction, 'OFFICER', actualTier, ctx, 'cmd:points:adjust');
        return;
      }
      await handlePointsAdjust(interaction, ctx);
      return;
    }

    if (subcommand === 'rules' || subcommand === 'new-season') {
      const { allowed, actualTier } = await checkInteractionTier(interaction, ctx, 'GUILD_MASTER');
      if (!allowed) {
        await replyRbacDenied(
          interaction,
          'GUILD_MASTER',
          actualTier,
          ctx,
          `cmd:points:${subcommand}`,
        );
        return;
      }
      if (subcommand === 'rules') {
        await handlePointsRules(interaction, ctx);
        return;
      }
      await handlePointsNewSeason(interaction, ctx);
      return;
    }

    await interaction.reply({
      content: '⚠️ Lệnh con `/points` không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
