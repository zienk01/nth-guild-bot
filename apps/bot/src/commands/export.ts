import { asc, eq } from 'drizzle-orm';
import {
  AttachmentBuilder,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { events } from '@nth/db';
import {
  buildGuildWorkbookBuffer,
  loadGuildExportSnapshot,
} from '../services/excel-export.service.js';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR, fetchGuildRow } from './helpers.js';

function sanitizeFilenameSegment(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'season';
}

async function handleExportExcel(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  const season = interaction.options.getString('season')?.trim() || undefined;
  const eventId = interaction.options.getString('event_id')?.trim() || undefined;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let snapshot;
  try {
    snapshot = await loadGuildExportSnapshot(ctx.db, guildId, {
      seasonKey: season,
      eventId,
    });
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  const buffer = await buildGuildWorkbookBuffer(snapshot);
  const fileName = `nth-bang-chien-${sanitizeFilenameSegment(snapshot.seasonKey)}.xlsx`;
  const attachment = new AttachmentBuilder(buffer, { name: fileName });

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle('📊 Xuất File Excel Bang Hội (.xlsx)')
    .setDescription(
      `Đã tạo file Excel 4 sheet (\`Tong_Quan_Bang\`, \`Bang_Tich_Diem\`, \`Doi_Hinh_Chinh\`, \`Lich_Su_Giao_Dich\`) hoàn toàn trong RAM.`,
    )
    .addFields(
      { name: 'Mùa giải', value: `\`${snapshot.seasonKey}\``, inline: true },
      { name: 'Thành viên', value: `**${snapshot.leaderboard.length}**`, inline: true },
      { name: 'Sổ cái', value: `**${snapshot.ledger.length}** giao dịch`, inline: true },
      {
        name: 'Tab Doi_Hinh_Chinh',
        value: snapshot.mainEvent
          ? `**${snapshot.mainEvent.title}** (${snapshot.mainEvent.rows.length} dòng)`
          : '*Chưa có trận đang mở*',
        inline: false,
      },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • ExcelJS 4-Sheet Export' })
    .setTimestamp();

  await interaction.editReply({
    embeds: [embed],
    files: [attachment],
  });
}

async function handleExportSyncSheet(
  interaction: ChatInputCommandInteraction,
  ctx: BotContext,
): Promise<void> {
  const guildId = interaction.guildId!;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildRow = await fetchGuildRow(ctx.db, guildId);
  if (!guildRow) {
    await interaction.editReply({
      content: '⚠️ Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước nhé!',
    });
    return;
  }

  if (!guildRow.googleSheetId) {
    await interaction.editReply({
      content:
        '⚠️ Bang hội chưa liên kết Google Sheet. Hãy nhờ Bang Chủ chạy `/setup sheet <url_or_id>` trước!',
    });
    return;
  }

  if (!guildRow.sheetSyncEnabled) {
    await interaction.editReply({
      content:
        '⏸️ Đồng bộ Google Sheets đang tạm tắt (`sheet_sync_enabled = false`). Hãy bật lại bằng `/setup sheet <url_or_id> enabled:true`.',
    });
    return;
  }

  if (!ctx.sheetsSync) {
    await interaction.editReply({
      content:
        '⚠️ Google Sheets Sync chưa được khởi tạo trong runtime. Kiểm tra cấu hình `GOOGLE_SERVICE_ACCOUNT_EMAIL` & `GOOGLE_PRIVATE_KEY`.',
    });
    return;
  }

  const startedAt = Date.now();
  try {
    await ctx.sheetsSync.flushNow(guildId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.logger.warn(
      { correlationId: interaction.id, guildId, err: message },
      'Manual /export sync-sheet failed',
    );
    await interaction.editReply({
      content: `❌ Đồng bộ Google Sheets thất bại: \`${message.slice(0, 220)}\`\n💡 Hãy chắc chắn file Sheet đã chia sẻ quyền **Editor** cho email Service Account.`,
    });
    return;
  }

  const durationMs = Date.now() - startedAt;
  const sheetUrl = `https://docs.google.com/spreadsheets/d/${guildRow.googleSheetId}/edit`;

  const embed = new EmbedBuilder()
    .setColor(0x22c55e)
    .setTitle('✅ Đã Đồng Bộ Google Sheets Thành Công')
    .addFields(
      { name: 'Link Google Sheets', value: sheetUrl, inline: false },
      { name: 'Thời gian xử lý', value: `**${durationMs} ms**`, inline: true },
      { name: 'Mùa giải', value: `\`${guildRow.activeSeasonKey}\``, inline: true },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Google Sheets API v4 batchUpdate' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}

export const exportCommand: SlashCommandModule = {
  minTier: 'OFFICER',
  data: new SlashCommandBuilder()
    .setName('export')
    .setDescription('Xuất file Excel (.xlsx) offline hoặc đồng bộ ngay lên Google Sheets (Officer)')
    .addSubcommand((sub) =>
      sub
        .setName('excel')
        .setDescription('Xuất file .xlsx 4 sheet (Tổng quan, Tích điểm, Đội hình, Sổ cái)')
        .addStringOption((opt) =>
          opt
            .setName('season')
            .setDescription('Mã mùa giải cần xuất (mặc định mùa hiện tại, vd: 2026-12)')
            .setMaxLength(32)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('event_id')
            .setDescription('Chọn trận cụ thể cho tab Doi_Hinh_Chinh (mặc định trận chính)')
            .setAutocomplete(true)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('sync-sheet')
        .setDescription('Ép đồng bộ ngay toàn bộ dữ liệu lên Google Sheets (bỏ qua chờ 4 giây)'),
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
    if (subcommand === 'excel') {
      await handleExportExcel(interaction, ctx);
      return;
    }
    if (subcommand === 'sync-sheet') {
      await handleExportSyncSheet(interaction, ctx);
      return;
    }

    await interaction.reply({
      content: '⚠️ Lệnh con `/export` không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
