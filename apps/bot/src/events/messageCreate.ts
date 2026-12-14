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
import { buildHelpPage, normalizeHelpCategory } from '../commands/help.js';
import {
  batchEmbedsForMessages,
  BONG_NGOO_ACCENT_COLOR,
  fetchGuildClasses,
  fetchGuildRow,
} from '../commands/helpers.js';
import { buildProfileCard } from '../commands/profile.js';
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

const GREETINGS = [
  'Ơi ơiii, Bổng đây nè 🌷',
  'Gọi Bổng chi đó, nhớ Bổng hả? 🤭',
  'Dạaa, Bổng nghe nè 💗',
  'Ai gọi Bổng mà ngọt dữ vậy ta 🍓',
  'Nghe gọi là Bổng chạy tới liền 🐾',
  'Bổng đây, cần Bổng phụ gì hông? 👀',
  'Suỵt, Bổng đang trốn bang chủ đó 🙈',
  'Vừa nhắc tới Bổng hả? Bổng ló mặt liền nè 🐣',
];
let greetingIndex = Math.floor(Math.random() * GREETINGS.length);

const SLASH_GUIDES: Record<string, string> = {
  setup: '🌷 Dùng `/setup init` để lập bang, `/setup sheet` để nối Google Sheets và `/setup prefix` để đổi cách gọi Bổng nha!',
  create: '📅 Lên kèo bằng `/event create` nha. Nhớ nhập giờ Việt Nam giúp Bổng nhé!',
  team: '⚔️ Tạo tổ bằng `/team init`, chia đội bằng `/team auto-balance`. Muốn chuyển người thì dùng `/team move`, chốt xong đăng bằng `/team publish` nha!',
  export: '📊 Muốn lấy file Excel thì gõ `/export excel`. Cần cập nhật Google Sheets ngay thì dùng `/export sync-sheet` nha!',
  points: '🏅 Xem ai đang dẫn đầu bằng `/points leaderboard` nha! Chỉnh điểm, đổi luật hoặc mở mùa mới bằng `/points adjust`, `/points rules` và `/points new-season`.',
  debug: '🩺 Bang Chủ gõ `/debug health` xem Bổng có khỏe không nha!',
  checkin: '🎙️ Cả đội vào voice đủ chưa nè? Dùng `/event checkin-voice` để Bổng chấm công nha!',
  noshow: '📋 Dùng `/event checkin-voice` rồi kiểm tra kỹ danh sách người vắng trước khi bấm xác nhận trừ điểm nha.',
  swap: '🔄 Muốn chuyển ai sang tổ khác thì gõ `/team move` nha!',
  publish: '📢 Chốt đội hình rồi thì gõ `/team publish` để Bổng đăng cho cả bang xem nha!',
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
      content: '🍵 Lịch bang mình đang trống nè. Khi nào có kèo, Officer mở lịch bằng `/event create` nha!',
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
    return `\`${evt.id.slice(0, 8)}\` • ${statusLabel} • **${evt.title}**${opp} — **${confirmedCounts[idx]}/${evt.maxPlayers}** — <t:${unix}:F> · <t:${unix}:R>${msgLink}`;
  });

  const chunks = chunkEmbedLines(lines, 950).slice(0, 4);
  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`📅 Bang mình có ${rows.length} sự kiện sắp tới`)
    .setFooter({ text: 'Bổng Ngoo • Xem lịch đầy đủ bằng /event list' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name:
        chunks.length === 1
          ? 'Danh sách sự kiện'
          : `Danh sách sự kiện · ${idx + 1}/${chunks.length}`,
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
      content: `🌸 <@${targetUserId}> chưa có hồ sơ nè. Dùng \`/profile set\` để Bổng lưu tên, phái và công lực nha!`,
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }

  const allClasses = await fetchGuildClasses(ctx.db, guildId, false);
  const primaryClass = allClasses.find((c) => c.id === profile.primaryClassId);
  const secondaryClass = allClasses.find((c) => c.id === profile.secondaryClassId);
  await message.reply({
    embeds: [buildProfileCard(profile, primaryClass, secondaryClass)],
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
      content: '🌱 Nhờ Bang Chủ chạy `/setup init` để Bổng chuẩn bị cho bang mình nha!',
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
          return `${medal} ${name} ·  **${entry.earnedPoints}** điểm  ·  🎁 ${entry.spendablePoints}`;
        })
      : ['*Chưa có dữ liệu tích điểm trong mùa này.*'];

  const chunks = chunkEmbedLines(lines, 950).slice(0, 3);
  const embed = new EmbedBuilder()
    .setColor(BONG_NGOO_ACCENT_COLOR)
    .setTitle(`🏆 Top chuyên cần  ·  Mùa ${targetSeason}`)
    .setFooter({ text: 'Bổng Ngoo  •  🎁 Điểm đổi quà' })
    .setTimestamp();

  chunks.forEach((chunk, idx) => {
    embed.addFields({
      name:
        chunks.length === 1
          ? 'Top 10 Bang Hội'
          : `Top 10 bang · ${idx + 1}/${chunks.length}`,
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
      content: '🙈 Bổng chỉ được cho **Bang Chủ** hoặc quản trị viên xem tổng quan bang thôi nha.',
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
      content: `🌷 Ở đây cứ gọi \`${currentPrefix}\` là Bổng có mặt nha! Muốn đổi thì nhờ Bang Chủ dùng \`/setup prefix\` hoặc gõ \`${formatPrefixUsage(currentPrefix, 'prefix')}\` rồi thêm prefix mới phía sau.`,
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
      content: '🌷 Nhờ **Bang Chủ** hoặc quản trị viên đổi cách gọi Bổng giúp nha!',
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
    .setTitle('🌸 Bổng nhớ rồi nha!')
    .setDescription(
      `Từ giờ gọi Bổng bằng \`${result.prefix}\` thay cho \`${result.previousPrefix}\` nha. Thử gõ \`${formatPrefixUsage(result.prefix, 'help')}\` xem nè!`,
    )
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
      const greeting = GREETINGS[greetingIndex];
      greetingIndex = (greetingIndex + 1) % GREETINGS.length;
      await message.reply({
        content: greeting,
        allowedMentions: SAFE_MENTIONS,
      });
      return;
    }

    if (command === 'help' || command === 'h' || command === 'lenh' || command === 'huongdan') {
      const category = normalizeHelpCategory(args[0]);
      await message.reply({
        ...buildHelpPage(prefix, category, getBotAvatarUrl(message)),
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
        content: `🏓 Bổng vẫn ở đây nè! Discord: **${wsPing >= 0 ? `${wsPing}ms` : 'N/A'}** • Dữ liệu: **${dbLatencyMs}ms** • Prefix: \`${prefix}\``,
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
      content: `Ủa, lệnh này Bổng chưa học tới 🥹 Gõ \`${formatPrefixUsage(prefix, 'help')}\` xem Bổng biết làm gì nha!`,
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
        content: `🥺 Bổng bị khựng một chút, thử lại giúp Bổng nha! Mã lỗi \`${message.id}\`.`,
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
