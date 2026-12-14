import { and, asc, eq, or } from 'drizzle-orm';
import {
  EmbedBuilder,
  type Message,
} from 'discord.js';
import {
  events,
  eventSignups,
  memberProfiles,
  type EventRow,
} from '@nth/db';
import {
  chunkEmbedLines,
  DEFAULT_COMMAND_PREFIX,
  formatPrefixUsage,
  parsePrefixCommand,
} from '@nth/shared';
import { buildClassListEmbed } from '../commands/class.js';
import { buildHelpEmbed, normalizeHelpCategory } from '../commands/help.js';
import {
  batchEmbedsForMessages,
  BONG_NGOO_ACCENT_COLOR,
  fetchGuildClasses,
  fetchGuildRow,
  parseHexColor,
} from '../commands/helpers.js';
import { buildOverviewEmbeds } from '../commands/overview.js';
import { buildMemberStatsEmbed } from '../commands/stats.js';
import {
  loadGuildOverviewReport,
  loadMemberPersonalStats,
} from '../services/analytics.service.js';
import { getSeasonLeaderboard } from '../services/points.service.js';
import { updateGuildCommandPrefix } from '../services/prefix.service.js';
import { formatDiscordMessageLink } from '../services/roster.service.js';
import type { BotContext } from '../types.js';
import { checkInteractionTier } from './interactionCreate.js';

const SAFE_MENTIONS = { parse: [] as [], repliedUser: true };

const SLASH_GUIDES: Record<string, string> = {
  setup: '⚙️ Để cấu hình bang hội, phân quyền 3 cấp hoặc gắn Google Sheet, hãy dùng `/setup init`, `/setup sheet` hoặc `/setup prefix`.',
  create: '📅 Để tạo lịch Bang Chiến / Scrim mới kèm giờ chuẩn UTC+7, hãy dùng `/event create`.',
  team: '⚔️ Để tự động xếp đội 6 người, đổi slot hoặc đăng đội hình, hãy dùng `/team auto-balance`, `/team swap`, `/team set-lane` hoặc `/team publish`.',
  export: '📊 Để xuất file Excel `.xlsx` 4 sheet hoặc đồng bộ Google Sheets ngay, hãy dùng `/export excel` hoặc `/export sheet-sync`.',
  points: '🏅 Để thưởng/phạt/đổi quà, chỉnh quy tắc điểm hoặc kết chuyển mùa, hãy dùng `/points adjust`, `/points rules` hoặc `/points season-rollover` (hoặc gõ `top` để xem BXH nhanh).',
  debug: '🩺 Để kiểm tra chi tiết sức khỏe & log hệ thống (Bang Chủ), hãy dùng `/debug health` hoặc `/debug logs`.',
  checkin: '🎙️ Để chấm công tự động từ Voice nhiều phòng, hãy dùng `/event checkin-voice`.',
  noshow: '❌ Để rà soát và phạt No-Show có bước xác nhận, hãy dùng `/event noshow`.',
  swap: '🔄 Để đổi vị trí 2 thành viên giữa các tổ, hãy dùng `/team swap`.',
  publish: '📢 Để đăng bảng đội hình hoàn chỉnh ra kênh bang, hãy dùng `/team publish`.',
};

function extractTargetUserId(message: Message, firstArg?: string): string {
  const mentioned = message.mentions?.users?.first();
  if (mentioned?.id) {
    return mentioned.id;
  }
  if (firstArg) {
    const mentionMatch = firstArg.match(/^<@!?(\d{15,22})>$/);
    if (mentionMatch?.[1]) {
      return mentionMatch[1];
    }
    if (/^\d{15,22}$/.test(firstArg)) {
      return firstArg;
    }
  }
  return message.author.id;
}

async function resolveGuildPrefix(ctx: BotContext, guildId: string): Promise<string> {
  if (ctx.prefixCache) {
    return ctx.prefixCache.get(ctx.db, guildId);
  }
  const row = await fetchGuildRow(ctx.db, guildId);
  return row?.commandPrefix?.trim() || DEFAULT_COMMAND_PREFIX;
}

function getBotAvatarUrl(message: Message): string | null {
  const user = message.client?.user;
  if (user && typeof user.displayAvatarURL === 'function') {
    return user.displayAvatarURL();
  }
  return null;
}

async function handlePrefixClass(message: Message, ctx: BotContext): Promise<void> {
  const guildId = message.guildId!;
  const classes = await fetchGuildClasses(ctx.db, guildId, false);
  if (classes.length === 0) {
    await message.reply({
      content:
        '⚠️ Bang hội chưa có lưu phái nào. Nhờ Bang Chủ chạy `/setup init` để khởi tạo 10 lưu phái Nghịch Thủy Hàn nhé!',
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }
  await message.reply({
    embeds: [buildClassListEmbed(classes)],
    allowedMentions: SAFE_MENTIONS,
  });
}

async function handlePrefixEvents(message: Message, ctx: BotContext): Promise<void> {
  const guildId = message.guildId!;
  const query = ctx.db
    .select()
    .from(events)
    .where(
      and(
        eq(events.guildId, guildId),
        or(eq(events.status, 'OPEN'), eq(events.status, 'LOCKED')),
      ),
    );
  const rows: EventRow[] =
    typeof (query as { orderBy?: unknown }).orderBy === 'function'
      ? await query.orderBy(asc(events.startAt))
      : await query;

  if (rows.length === 0) {
    await message.reply({
      content: '📭 Hiện chưa có sự kiện Bang Chiến / Scrim nào đang mở. Officer tạo mới bằng `/event create` nhé!',
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const confirmedCounts = await Promise.all(
    rows.map(async (evt) => {
      const signups = await ctx.db
        .select()
        .from(eventSignups)
        .where(eq(eventSignups.eventId, evt.id));
      return signups.filter((s) => s.status === 'CONFIRMED').length;
    }),
  );

  const lines = rows.map((evt, idx) => {
    const unix = Math.floor(evt.startAt.getTime() / 1000);
    const statusLabel = evt.status === 'LOCKED' ? '🔒 Khóa sổ' : '🟢 Đang mở';
    const opp = evt.opponentName ? ` vs **${evt.opponentName}**` : '';
    const msgLink =
      evt.channelId && evt.messageId
        ? ` • [Điểm danh](${formatDiscordMessageLink(guildId, evt.channelId, evt.messageId)})`
        : '';
    return `\`${evt.id.slice(0, 8)}\` • ${statusLabel} • **${evt.title}**${opp} — **${confirmedCounts[idx]}/${evt.maxPlayers}** — <t:${unix}:F> (<t:${unix}:R>)${msgLink}`;
  });

  const chunks = chunkEmbedLines(lines, 950).slice(0, 4);
  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`📅 Lịch Bang Chiến & Sự Kiện Sắp Tới (${rows.length})`)
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Dùng /event list để xem đầy đủ' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name:
        chunks.length === 1
          ? 'Danh sách sự kiện'
          : `Danh sách sự kiện (${idx + 1}/${chunks.length})`,
      value: chunk,
      inline: false,
    });
  });

  await message.reply({
    embeds: [embed],
    allowedMentions: SAFE_MENTIONS,
  });
}

async function handlePrefixProfile(
  message: Message,
  ctx: BotContext,
  firstArg?: string,
): Promise<void> {
  const guildId = message.guildId!;
  const targetUserId = extractTargetUserId(message, firstArg);

  const query = ctx.db
    .select()
    .from(memberProfiles)
    .where(and(eq(memberProfiles.guildId, guildId), eq(memberProfiles.discordUserId, targetUserId)));
  const rows =
    typeof (query as { limit?: unknown }).limit === 'function'
      ? await query.limit(1)
      : await query;
  const profile = rows[0];

  if (!profile) {
    await message.reply({
      content: `🌸 <@${targetUserId}> chưa khai báo hồ sơ nhân vật. Dùng \`/profile set\` để đăng ký IGN, Lưu phái và Công lực nhé!`,
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const allClasses = await fetchGuildClasses(ctx.db, guildId, false);
  const primaryClass = allClasses.find((c) => c.id === profile.primaryClassId);
  const secondaryClass = allClasses.find((c) => c.id === profile.secondaryClassId);
  const updatedUnix = Math.floor(profile.updatedAt.getTime() / 1000);

  const embed = new EmbedBuilder()
    .setColor(parseHexColor(primaryClass?.colorHex, BONG_NGOO_ACCENT_COLOR))
    .setTitle(`🪪 Hồ Sơ Bang Hội — ${profile.ign}`)
    .setDescription(`Thành viên Discord: <@${targetUserId}>`)
    .addFields(
      { name: 'IGN', value: `**${profile.ign}**`, inline: true },
      {
        name: 'Công lực',
        value: `⚔️ **${profile.combatPower.toLocaleString('en-US')}**`,
        inline: true,
      },
      {
        name: 'Lưu phái chính',
        value: primaryClass
          ? `${primaryClass.emojiMarkup} **${primaryClass.nameVi}** (\`${primaryClass.code}\`)`
          : '*Chưa chọn*',
        inline: false,
      },
      {
        name: 'Lưu phái phụ',
        value: secondaryClass
          ? `${secondaryClass.emojiMarkup} **${secondaryClass.nameVi}** (\`${secondaryClass.code}\`)`
          : '*Chưa chọn*',
        inline: false,
      },
      { name: 'Cập nhật gần nhất', value: `<t:${updatedUnix}:R>`, inline: false },
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Cập nhật bằng /profile set' });

  if (primaryClass?.logoUrl) {
    embed.setThumbnail(primaryClass.logoUrl);
  }

  await message.reply({
    embeds: [embed],
    allowedMentions: SAFE_MENTIONS,
  });
}

async function handlePrefixStats(
  message: Message,
  ctx: BotContext,
  firstArg?: string,
): Promise<void> {
  const guildId = message.guildId!;
  const targetUserId = extractTargetUserId(message, firstArg);

  try {
    const report = await loadMemberPersonalStats(ctx.db, guildId, targetUserId);
    await message.reply({
      embeds: [buildMemberStatsEmbed(report)],
      allowedMentions: SAFE_MENTIONS,
    });
  } catch (err) {
    await message.reply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
      allowedMentions: SAFE_MENTIONS,
    });
  }
}

async function handlePrefixLeaderboard(message: Message, ctx: BotContext): Promise<void> {
  const guildId = message.guildId!;
  const guildRow = await fetchGuildRow(ctx.db, guildId);
  if (!guildRow) {
    await message.reply({
      content: '⚠️ Bang hội chưa chạy `/setup init`. Hãy nhờ Bang Chủ khởi tạo bang trước nhé!',
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const targetSeason = guildRow.activeSeasonKey;
  let rows;
  try {
    rows = await getSeasonLeaderboard(ctx.db, guildId, targetSeason);
  } catch (err) {
    await message.reply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const topRows = rows.slice(0, 10);
  const lines =
    topRows.length > 0
      ? topRows.map((entry, idx) => {
          const medal =
            idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `**#${idx + 1}**`;
          const name = entry.ign ? `**${entry.ign}**` : `<@${entry.discordUserId}>`;
          return `${medal} ${name} — **${entry.earnedPoints}** điểm *(Dư đổi quà: ${entry.spendablePoints})*`;
        })
      : ['*Chưa có dữ liệu tích điểm trong mùa này.*'];

  const chunks = chunkEmbedLines(lines, 950).slice(0, 3);
  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`🏆 Bảng Xếp Hạng Chuyên Cần — Mùa ${targetSeason}`)
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Xếp theo điểm chuyên cần (earnedPoints)' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name:
        chunks.length === 1
          ? 'Top 10 Bang Hội'
          : `Top 10 Bang Hội (${idx + 1}/${chunks.length})`,
      value: chunk,
      inline: false,
    });
  });

  await message.reply({
    embeds: [embed],
    allowedMentions: SAFE_MENTIONS,
  });
}

async function handlePrefixOverview(message: Message, ctx: BotContext): Promise<void> {
  const guildId = message.guildId!;
  const tierCheck = await checkInteractionTier(
    {
      id: message.id,
      guildId,
      guild: message.guild,
      user: message.author,
      member: message.member,
    },
    ctx,
    'GUILD_MASTER',
  );

  if (!tierCheck.allowed) {
    await message.reply({
      content: '🚫 Bổng Ngoo xin lỗi nha! Lệnh tổng quan bang hội chỉ dành cho **Bang Chủ** (hoặc Quản trị viên máy chủ).',
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  let report;
  try {
    report = await loadGuildOverviewReport(ctx.db, guildId);
  } catch (err) {
    await message.reply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const embeds = buildOverviewEmbeds(report);
  const [firstBatch, ...overflowBatches] = batchEmbedsForMessages(embeds);
  if (firstBatch) {
    await message.reply({
      embeds: firstBatch,
      allowedMentions: SAFE_MENTIONS,
    });
  }
  const sendableChannel = message.channel as { send?: (payload: unknown) => Promise<unknown> };
  if (typeof sendableChannel?.send === 'function') {
    for (const batch of overflowBatches) {
      await sendableChannel.send({
        embeds: batch,
        allowedMentions: { parse: [] },
      });
    }
  }
}

async function handlePrefixChange(
  message: Message,
  ctx: BotContext,
  currentPrefix: string,
  newRawPrefix?: string,
): Promise<void> {
  const guildId = message.guildId!;
  if (!newRawPrefix) {
    await message.reply({
      content: `🌸 Prefix hiện tại của server là \`${currentPrefix}\`.\nBang Chủ có thể đổi bằng \`${formatPrefixUsage(currentPrefix, 'prefix <mới>')}\` hoặc \`/setup prefix\`.`,
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const tierCheck = await checkInteractionTier(
    {
      id: message.id,
      guildId,
      guild: message.guild,
      user: message.author,
      member: message.member,
    },
    ctx,
    'GUILD_MASTER',
  );

  if (!tierCheck.allowed) {
    await message.reply({
      content: '🚫 Bổng Ngoo xin lỗi nha! Chỉ **Bang Chủ** (hoặc Quản trị viên máy chủ) mới được đổi prefix gọi bot.',
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const guildName = message.guild?.name ?? 'Bang Hội Nghịch Thủy Hàn';
  const result = await updateGuildCommandPrefix(
    ctx.db,
    guildId,
    guildName,
    newRawPrefix,
    ctx.prefixCache,
  );

  if (!result.ok) {
    await message.reply({
      content: `⚠️ ${result.error}`,
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle('🌸 Bổng Ngoo — Đã Cập Nhật Prefix Gọi Bot')
    .setDescription(
      `Prefix của server đã đổi từ \`${result.previousPrefix}\` sang \`${result.prefix}\`.\nThử ngay: \`${formatPrefixUsage(result.prefix, 'help')}\` hoặc \`${formatPrefixUsage(result.prefix, 'class')}\`.`,
    )
    .setFooter({ text: 'Bổng Ngoo (Tố Vấn) • Có hiệu lực ngay lập tức' })
    .setTimestamp();

  await message.reply({
    embeds: [embed],
    allowedMentions: SAFE_MENTIONS,
  });
}

/**
 * Handle Discord `Events.MessageCreate` for per-guild configurable prefix commands (default: `boo`).
 */
export async function handlePrefixMessage(message: Message, ctx: BotContext): Promise<void> {
  if (message.author?.bot || !message.guildId) {
    return;
  }

  const content = message.content?.trim();
  if (!content) {
    return;
  }

  const guildId = message.guildId;
  let prefix: string;
  try {
    prefix = await resolveGuildPrefix(ctx, guildId);
  } catch (err) {
    // This lookup runs for ordinary chat too. Never reply before identifying a command.
    ctx.logger.error(
      { guildId, correlationId: message.id, errorType: err instanceof Error ? err.name : 'unknown' },
      'Failed to load guild prefix',
    );
    return;
  }
  const parsed = parsePrefixCommand(content, prefix);
  if (!parsed) {
    return;
  }

  const startedAt = Date.now();
  try {
    const { command, args } = parsed;

    if (command === '' || command === 'ơi' || command === 'oi') {
      await message.reply({
        content: `🌸 Dạ Bổng Ngoo (Phái Tố Vấn) nghe nè! Gõ \`${formatPrefixUsage(prefix, 'help')}\` hoặc \`/help\` để xem toàn bộ lệnh bang hội nha!`,
        allowedMentions: SAFE_MENTIONS,
      });
      return;
    }

    if (command === 'help' || command === 'h' || command === 'lenh' || command === 'huongdan') {
      const category = normalizeHelpCategory(args[0]);
      const embed = buildHelpEmbed(prefix, category, getBotAvatarUrl(message));
      await message.reply({
        embeds: [embed],
        allowedMentions: SAFE_MENTIONS,
      });
      return;
    }

    if (command === 'ping') {
      const wsPing = Number.isFinite(message.client?.ws?.ping)
        ? Math.round(message.client.ws.ping)
        : -1;
      const dbLatencyMs = await ctx.dbPing();
      await message.reply({
        content: `🌸 Pong! Discord Gateway: **${wsPing >= 0 ? `${wsPing}ms` : 'N/A'}** • Supabase DB: **${dbLatencyMs}ms** • Prefix: \`${prefix}\``,
        allowedMentions: SAFE_MENTIONS,
      });
      return;
    }

    if (command === 'class' || command === 'phai' || command === 'classes') {
      await handlePrefixClass(message, ctx);
      return;
    }

    if (command === 'event' || command === 'events' || command === 'lich') {
      await handlePrefixEvents(message, ctx);
      return;
    }

    if (command === 'profile' || command === 'hoso' || command === 'me') {
      await handlePrefixProfile(message, ctx, args[0]);
      return;
    }

    if (command === 'stats' || command === 'diem') {
      await handlePrefixStats(message, ctx, args[0]);
      return;
    }

    if (command === 'top' || command === 'rank' || command === 'bxh' || command === 'leaderboard') {
      await handlePrefixLeaderboard(message, ctx);
      return;
    }

    if (command === 'overview' || command === 'tongquan') {
      await handlePrefixOverview(message, ctx);
      return;
    }

    if (command === 'prefix') {
      await handlePrefixChange(message, ctx, prefix, parsed.rawArgs);
      return;
    }

    const slashGuide = SLASH_GUIDES[command];
    if (slashGuide) {
      await message.reply({
        content: slashGuide,
        allowedMentions: SAFE_MENTIONS,
      });
      return;
    }

    await message.reply({
      content: `🌸 Bổng Ngoo chưa biết lệnh \`${formatPrefixUsage(prefix, command)}\`. Gõ \`${formatPrefixUsage(prefix, 'help')}\` hoặc \`/help\` để xem danh sách lệnh nha!`,
      allowedMentions: SAFE_MENTIONS,
    });
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    ctx.logger.error(
      {
        correlationId: message.id,
        guildId,
        userId: message.author.id,
        prefixCommand: parsed.command || '(bare)',
        durationMs,
        err: err instanceof Error ? err.message : String(err),
      },
      'Unhandled error while executing prefix command',
    );
    await message
      .reply({
        content: `❌ Bổng Ngoo gặp sự cố khi xử lý lệnh prefix (mã lỗi: \`${message.id}\`). Thử lại hoặc dùng lệnh \`/\` nhé!`,
        allowedMentions: SAFE_MENTIONS,
      })
      .catch(() => undefined);
  } finally {
    ctx.logger.info(
      {
        correlationId: message.id,
        guildId,
        userId: message.author.id,
        prefixCommand: parsed.command || '(bare)',
        durationMs: Date.now() - startedAt,
      },
      'Prefix command handled',
    );
  }
}
