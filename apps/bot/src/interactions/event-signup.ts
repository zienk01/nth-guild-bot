import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  parseEmoji,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Client,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import type { GameClassRow } from '@nth/db';
import type { SignupStatus } from '@nth/shared';
import { fetchGuildClasses, ROLE_BADGES } from '../commands/helpers.js';
import { checkInteractionTier, replyRbacDenied } from '../events/interactionCreate.js';
import { applyNoShowPenalties } from '../services/points.service.js';
import {
  fetchEventById,
  fetchEventSignupForUser,
  fetchMemberProfile,
  refreshEventMessage,
  upsertEventSignup,
  type EventRecord,
} from '../services/roster.service.js';
import type { BotContext, ComponentHandler } from '../types.js';

type QuickClassMode = 'CONFIRMED' | 'KEEP_OR_CONFIRM';

const SIGNUP_STATUS_LABELS: Record<SignupStatus, string> = {
  CONFIRMED: '✅ Chính thức',
  BENCH: '🪑 Dự bị',
  TENTATIVE: '⏰ Vào trễ',
  ABSENT: '🌙 Xin vắng',
};

function parseSuffixId(customId: string, prefix: string): string | null {
  if (!customId.startsWith(prefix)) {
    return null;
  }
  const rest = customId.slice(prefix.length).trim();
  return rest.length > 0 ? rest : null;
}

function parseQuickClassCustomId(
  customId: string,
): { eventId: string; mode: QuickClassMode } | null {
  const prefix = 'evt:quickclass:';
  if (!customId.startsWith(prefix)) {
    return null;
  }
  const rest = customId.slice(prefix.length);
  const sepIdx = rest.lastIndexOf(':');
  if (sepIdx <= 0) {
    return null;
  }
  const eventId = rest.slice(0, sepIdx).trim();
  const modeRaw = rest.slice(sepIdx + 1).trim();
  if (!eventId || (modeRaw !== 'CONFIRMED' && modeRaw !== 'KEEP_OR_CONFIRM')) {
    return null;
  }
  return { eventId, mode: modeRaw };
}

async function checkEventOpen(
  ctx: BotContext,
  eventId: string,
  guildId: string,
): Promise<{ ok: true; event: EventRecord } | { ok: false; message: string }> {
  const event = await fetchEventById(ctx.db, eventId);
  if (!event || event.guildId !== guildId) {
    return {
      ok: false,
      message: 'Bổng không tìm thấy trận này nữa. Xem lịch mới trong `/event list` nha!',
    };
  }
  if (event.status === 'LOCKED') {
    return {
      ok: false,
      message: '🔒 Trận này đã khóa sổ rồi. Nếu cần đổi, nhắn Officer giúp Bổng nha!',
    };
  }
  if (event.status === 'COMPLETED') {
    return {
      ok: false,
      message: '🏁 Sự kiện này đã kết thúc rồi.',
    };
  }
  if (event.status === 'CANCELLED') {
    return {
      ok: false,
      message: '🚫 Sự kiện này đã bị hủy.',
    };
  }
  return { ok: true, event };
}

function resolveOptionEmoji(
  cls: GameClassRow,
): { id?: string; name?: string; animated?: boolean } | undefined {
  const parsed = parseEmoji(cls.emojiMarkup);
  if (parsed?.id) {
    return {
      id: parsed.id,
      ...(parsed.name ? { name: parsed.name } : {}),
      animated: parsed.animated,
    };
  }
  if (cls.appEmojiId && /^\d+$/.test(cls.appEmojiId)) {
    return { id: cls.appEmojiId };
  }
  if (parsed?.name && /\p{Extended_Pictographic}/u.test(cls.emojiMarkup)) {
    return { name: parsed.name };
  }
  return undefined;
}

function buildQuickClassSelectRow(
  eventId: string,
  mode: QuickClassMode,
  classes: readonly GameClassRow[],
): ActionRowBuilder<StringSelectMenuBuilder> {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`evt:quickclass:${eventId}:${mode}`)
    .setPlaceholder('Trận này bạn chơi phái nào?')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      classes.slice(0, 25).map((cls) => {
        const option = new StringSelectMenuOptionBuilder()
          .setLabel(cls.nameVi.slice(0, 100))
          .setValue(cls.id)
          .setDescription(`${ROLE_BADGES[cls.roleGroup]} • ${cls.code}`.slice(0, 100));
        const emoji = resolveOptionEmoji(cls);
        if (emoji) {
          option.setEmoji(emoji);
        }
        return option;
      }),
    );

  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

async function safeRefreshAndSync(
  client: Pick<Client, 'channels'>,
  ctx: BotContext,
  guildId: string,
  eventId: string,
  correlationId: string,
): Promise<void> {
  try {
    await refreshEventMessage(client, ctx.db, eventId);
  } catch (err) {
    ctx.logger.warn(
      {
        correlationId,
        guildId,
        eventId,
        err: err instanceof Error ? err.message : String(err),
      },
      'Failed to refresh Discord event roster message after signup update',
    );
  }

  ctx.sheetsSync?.schedule(guildId, eventId);
}

async function handleJoinButton(
  interaction: ButtonInteraction,
  ctx: BotContext,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildId = interaction.guildId!;
  const userId = interaction.user.id;
  const eventId = parseSuffixId(interaction.customId, 'evt:join:');
  if (!eventId) {
    await interaction.editReply({ content: '⚠️ Mã sự kiện trên nút bấm không hợp lệ.' });
    return;
  }

  const gate = await checkEventOpen(ctx, eventId, guildId);
  if (!gate.ok) {
    await interaction.editReply({ content: gate.message });
    return;
  }

  const [profile, activeClasses] = await Promise.all([
    fetchMemberProfile(ctx.db, guildId, userId),
    fetchGuildClasses(ctx.db, guildId, true),
  ]);

  const matchedProfileClass = profile?.primaryClassId
    ? activeClasses.find((cls) => cls.id === profile.primaryClassId)
    : undefined;

  if (matchedProfileClass) {
    await upsertEventSignup(ctx.db, {
      eventId,
      guildId,
      userId,
      classId: matchedProfileClass.id,
      status: 'CONFIRMED',
      note: null,
    });
    await safeRefreshAndSync(interaction.client, ctx, guildId, eventId, interaction.id);

    await interaction.editReply({
      content: `✅ Bổng ghi tên bạn vào **${gate.event.title}** rồi nha!\n${matchedProfileClass.emojiMarkup} **${matchedProfileClass.nameVi}**  ·  Chính thức`,
    });
    return;
  }

  if (activeClasses.length === 0) {
    await interaction.editReply({
      content:
        '⚠️ Bang hội chưa có danh sách Lưu phái đang mở. Nhờ Bang Chủ chạy `/setup init` trước nhé!',
    });
    return;
  }

  const selectRow = buildQuickClassSelectRow(eventId, 'CONFIRMED', activeClasses);
  await interaction.editReply({
    content:
      '🌸 Chọn phái bên dưới để Bổng ghi tên bạn vào trận nha! Muốn lần sau khỏi chọn lại thì dùng `/profile set`.',
    components: [selectRow],
  });
}

async function handleClassButton(
  interaction: ButtonInteraction,
  ctx: BotContext,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildId = interaction.guildId!;
  const userId = interaction.user.id;
  const eventId = parseSuffixId(interaction.customId, 'evt:class:');
  if (!eventId) {
    await interaction.editReply({ content: '⚠️ Mã sự kiện trên nút bấm không hợp lệ.' });
    return;
  }

  const gate = await checkEventOpen(ctx, eventId, guildId);
  if (!gate.ok) {
    await interaction.editReply({ content: gate.message });
    return;
  }

  const [activeClasses, existing] = await Promise.all([
    fetchGuildClasses(ctx.db, guildId, true),
    fetchEventSignupForUser(ctx.db, eventId, userId),
  ]);

  if (activeClasses.length === 0) {
    await interaction.editReply({
      content:
        '⚠️ Bang hội chưa có danh sách Lưu phái đang mở. Nhờ Bang Chủ chạy `/setup init` trước nhé!',
    });
    return;
  }

  const statusHint =
    existing && existing.status !== 'ABSENT'
      ? `\nBổng vẫn giữ bạn ở nhóm **${SIGNUP_STATUS_LABELS[existing.status]}** nha.`
      : '';
  const selectRow = buildQuickClassSelectRow(eventId, 'KEEP_OR_CONFIRM', activeClasses);

  await interaction.editReply({
    content: `Trận **${gate.event.title}** bạn muốn chơi phái nào nè?${statusHint}`,
    components: [selectRow],
  });
}

async function handleQuickStatusButton(
  interaction: ButtonInteraction,
  ctx: BotContext,
  prefix: 'evt:bench:' | 'evt:late:',
  status: 'BENCH' | 'TENTATIVE',
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildId = interaction.guildId!;
  const userId = interaction.user.id;
  const eventId = parseSuffixId(interaction.customId, prefix);
  if (!eventId) {
    await interaction.editReply({ content: '⚠️ Mã sự kiện trên nút bấm không hợp lệ.' });
    return;
  }

  const gate = await checkEventOpen(ctx, eventId, guildId);
  if (!gate.ok) {
    await interaction.editReply({ content: gate.message });
    return;
  }

  const saved = await upsertEventSignup(ctx.db, {
    eventId,
    guildId,
    userId,
    classId: null,
    status,
    note: null,
  });

  await safeRefreshAndSync(interaction.client, ctx, guildId, eventId, interaction.id);

  const profileTip = !saved.classId
    ? '\n💡 *Gợi ý: Bạn có thể bấm **Đổi phái** hoặc dùng `/profile set` để lưu phái chính cho các trận sau.*'
    : '';

  await interaction.editReply({
    content: `**${SIGNUP_STATUS_LABELS[status]}**  ·  ${gate.event.title}\nBổng ghi lại rồi nha!${profileTip}`,
  });
}

async function handleAbsentButton(interaction: ButtonInteraction): Promise<void> {
  const eventId = parseSuffixId(interaction.customId, 'evt:absent:');
  if (!eventId) {
    await interaction.reply({
      content: '⚠️ Mã sự kiện trên nút bấm không hợp lệ.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(`evt:absentmodal:${eventId}`)
    .setTitle('Báo vắng trận này');

  const reasonInput = new TextInputBuilder()
    .setCustomId('reason')
    .setLabel('Lý do xin vắng · Có thể để trống')
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(200)
    .setRequired(false)
    .setPlaceholder('Ví dụ: Bận tăng ca, việc gia đình, về trễ...');

  modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(reasonInput));

  // Discord requires showModal() to be the immediate first response (never defer beforehand).
  await interaction.showModal(modal);
}

async function handleQuickClassSelect(
  interaction: StringSelectMenuInteraction,
  ctx: BotContext,
): Promise<void> {
  await interaction.deferUpdate();

  const guildId = interaction.guildId!;
  const userId = interaction.user.id;
  const parsed = parseQuickClassCustomId(interaction.customId);
  if (!parsed) {
    await interaction.editReply({
      content: '⚠️ Dữ liệu chọn lưu phái không hợp lệ.',
      components: [],
    });
    return;
  }

  const gate = await checkEventOpen(ctx, parsed.eventId, guildId);
  if (!gate.ok) {
    await interaction.editReply({ content: gate.message, components: [] });
    return;
  }

  const selectedClassId = interaction.values[0];
  const activeClasses = await fetchGuildClasses(ctx.db, guildId, true);
  const selectedClass = activeClasses.find((cls) => cls.id === selectedClassId);
  if (!selectedClass) {
    await interaction.editReply({
      content: '⚠️ Lưu phái bạn vừa chọn không còn khả dụng. Vui lòng thử lại.',
      components: [],
    });
    return;
  }

  let nextStatus: SignupStatus = 'CONFIRMED';
  let nextNote: string | null = null;

  if (parsed.mode === 'KEEP_OR_CONFIRM') {
    const existing = await fetchEventSignupForUser(ctx.db, parsed.eventId, userId);
    if (existing && existing.status !== 'ABSENT') {
      nextStatus = existing.status;
      nextNote = existing.note;
    }
  }

  await upsertEventSignup(ctx.db, {
    eventId: parsed.eventId,
    guildId,
    userId,
    classId: selectedClass.id,
    status: nextStatus,
    note: nextNote,
  });

  await safeRefreshAndSync(interaction.client, ctx, guildId, parsed.eventId, interaction.id);

  await interaction.editReply({
    content: `${selectedClass.emojiMarkup} **${selectedClass.nameVi}**  ·  ${SIGNUP_STATUS_LABELS[nextStatus]}\nBổng lưu phái cho trận **${gate.event.title}** rồi nha!`,
    components: [],
  });
}

async function handleAbsentModalSubmit(
  interaction: ModalSubmitInteraction,
  ctx: BotContext,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildId = interaction.guildId!;
  const userId = interaction.user.id;
  const eventId = parseSuffixId(interaction.customId, 'evt:absentmodal:');
  if (!eventId) {
    await interaction.editReply({ content: '⚠️ Biểu mẫu xin vắng không hợp lệ.' });
    return;
  }

  const gate = await checkEventOpen(ctx, eventId, guildId);
  if (!gate.ok) {
    await interaction.editReply({ content: gate.message });
    return;
  }

  const rawReason = interaction.fields.getTextInputValue('reason');
  const note = rawReason.trim() || null;

  await upsertEventSignup(ctx.db, {
    eventId,
    guildId,
    userId,
    classId: null,
    status: 'ABSENT',
    note,
  });

  await safeRefreshAndSync(interaction.client, ctx, guildId, eventId, interaction.id);

  const reasonSuffix = note ? `\n📝 Lý do: *${note}*` : '';
  await interaction.editReply({
    content: `🌙 Bổng đã ghi bạn **xin vắng** trận **${gate.event.title}** rồi. Hẹn trận sau nha!${reasonSuffix}`,
  });
}

async function handleNoShowConfirmButton(
  interaction: ButtonInteraction,
  ctx: BotContext,
): Promise<void> {
  const { allowed, actualTier } = await checkInteractionTier(interaction, ctx, 'OFFICER');
  if (!allowed) {
    await replyRbacDenied(interaction, 'OFFICER', actualTier, ctx, 'btn:evt:noshow-confirm:');
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guildId = interaction.guildId!;
  const eventId = parseSuffixId(interaction.customId, 'evt:noshow-confirm:');
  if (!eventId) {
    await interaction.editReply({ content: '⚠️ Mã sự kiện trên nút bấm không hợp lệ.' });
    return;
  }

  let result;
  try {
    result = await applyNoShowPenalties(ctx.db, {
      guildId,
      eventId,
      officerId: interaction.user.id,
    });
  } catch (err) {
    await interaction.editReply({
      content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  ctx.sheetsSync?.schedule(guildId, eventId);

  await interaction.editReply({
    content: [
      `⚠️ Đã xác nhận trừ điểm **No-Show** cho sự kiện \`${eventId.slice(0, 8)}\`:`,
      `• Đã trừ điểm: **${result.penalizedCount}** thành viên`,
      `• Đã xử lý từ trước, không trừ lại: **${result.skippedDuplicates}** thành viên`,
    ].join('\n'),
  });
}

export const eventSignupButtonHandlers: ComponentHandler<ButtonInteraction>[] = [
  {
    prefix: 'evt:join:',
    minTier: 'MEMBER',
    execute: (interaction, ctx) => handleJoinButton(interaction, ctx),
  },
  {
    prefix: 'evt:class:',
    minTier: 'MEMBER',
    execute: (interaction, ctx) => handleClassButton(interaction, ctx),
  },
  {
    prefix: 'evt:bench:',
    minTier: 'MEMBER',
    execute: (interaction, ctx) =>
      handleQuickStatusButton(interaction, ctx, 'evt:bench:', 'BENCH'),
  },
  {
    prefix: 'evt:late:',
    minTier: 'MEMBER',
    execute: (interaction, ctx) =>
      handleQuickStatusButton(interaction, ctx, 'evt:late:', 'TENTATIVE'),
  },
  {
    prefix: 'evt:absent:',
    minTier: 'MEMBER',
    execute: (interaction) => handleAbsentButton(interaction),
  },
  {
    prefix: 'evt:noshow-confirm:',
    minTier: 'OFFICER',
    execute: (interaction, ctx) => handleNoShowConfirmButton(interaction, ctx),
  },
];

export const eventSignupSelectHandlers: ComponentHandler<StringSelectMenuInteraction>[] = [
  {
    prefix: 'evt:quickclass:',
    minTier: 'MEMBER',
    execute: (interaction, ctx) => handleQuickClassSelect(interaction, ctx),
  },
];

export const eventSignupModalHandlers: ComponentHandler<ModalSubmitInteraction>[] = [
  {
    prefix: 'evt:absentmodal:',
    minTier: 'MEMBER',
    execute: (interaction, ctx) => handleAbsentModalSubmit(interaction, ctx),
  },
];
