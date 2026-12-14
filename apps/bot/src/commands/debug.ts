import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getRecentLogs } from '@nth/shared';
import type { BotContext, SlashCommandModule } from '../types.js';
import { BONG_NGOO_ACCENT_COLOR } from './helpers.js';

function formatUptime(uptimeSec: number): string {
  const days = Math.floor(uptimeSec / 86400);
  const hours = Math.floor((uptimeSec % 86400) / 3600);
  const mins = Math.floor((uptimeSec % 3600) / 60);
  const secs = uptimeSec % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  if (mins > 0 || hours > 0 || days > 0) parts.push(`${mins}m`);
  parts.push(`${secs}s`);
  return parts.join(' ');
}

export const debugCommand: SlashCommandModule = {
  minTier: 'GUILD_MASTER',
  data: new SlashCommandBuilder()
    .setName('debug')
    .setDescription('Kiểm tra tình trạng kỹ thuật và chẩn đoán hệ thống Bổng Ngoo (Bang Chủ)')
    .addSubcommand((sub) =>
      sub
        .setName('health')
        .setDescription('Xem Gateway ping, độ trễ PostgreSQL, Google Sheets, Voice DAVE, AI và lỗi gần đây'),
    ),

  async execute(interaction, ctx) {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand !== 'health') {
      await interaction.reply({
        content: '⚠️ Lệnh con `/debug` không hợp lệ.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const wsPing = interaction.client?.ws?.ping;
    if (typeof wsPing === 'number' && Number.isFinite(wsPing) && wsPing >= 0) {
      ctx.diagnostics.setGatewayStatus({
        pingMs: wsPing,
        guildCount: interaction.client.guilds?.cache?.size,
      });
    }

    try {
      const latencyMs = await ctx.dbPing();
      ctx.diagnostics.setDbStatus({
        connected: Number.isFinite(latencyMs),
        latencyMs,
        lastError: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.diagnostics.setDbStatus({
        connected: false,
        latencyMs: null,
        lastError: message,
      });
    }

    const snap = ctx.diagnostics.snapshot();
    const { gateway, db, sheets, voice, ai } = snap.subsystems;
    const recentErrors = getRecentLogs({ level: 'error' });
    const latestError = recentErrors.at(-1);
    const queuedVoiceCount = Object.values(voice.queuedGuilds).reduce((sum, n) => sum + n, 0);

    const isHealthy = gateway.connected && db.connected;
    const embed = new EmbedBuilder()
      .setColor(isHealthy ? BONG_NGOO_ACCENT_COLOR : 0xd97706)
      .setTitle(isHealthy ? '🌱 Discord và dữ liệu đều ổn nè!' : '⚠️ Bổng đang gặp lỗi kết nối')
      .addFields(
        {
          name: 'Discord Gateway',
          value: [
            `Trạng thái: ${gateway.connected ? '🟢 Đã kết nối' : '🔴 Mất kết nối'}`,
            `Ping: **${gateway.pingMs ?? 'N/A'} ms**`,
            `Uptime: **${formatUptime(snap.uptimeSec)}** • Servers: **${gateway.guildCount}**`,
          ].join('\n'),
          inline: true,
        },
        {
          name: 'PostgreSQL Database',
          value: [
            `Trạng thái: ${db.connected ? '🟢 Sẵn sàng' : '🔴 Lỗi kết nối'}`,
            `Độ trễ: **${db.latencyMs ?? 'N/A'} ms**`,
            db.lastError ? `Lỗi: \`${db.lastError.slice(0, 120)}\`` : 'Không có lỗi',
          ].join('\n'),
          inline: true,
        },
        {
          name: 'Google Sheets Sync',
          value: [
            `Trạng thái: ${sheets.enabled ? '🟢 Đang bật' : '⚪ Chưa bật'}`,
            `Số bang đang chờ: **${sheets.pendingGuilds}**`,
            `Lần đồng bộ gần nhất: ${sheets.lastSyncAt ?? '*Chưa có*'}`,
            ...(sheets.lastError ? [`Lỗi: \`${sheets.lastError.slice(0, 120)}\``] : []),
          ].join('\n'),
          inline: false,
        },
        {
          name: 'Voice TTS · DAVE E2EE',
          value: [
            `DAVE: ${voice.daveReady ? '🟢 Sẵn sàng' : '⚪ Chưa khởi tạo'}`,
            `Kết nối Voice: **${voice.activeConnections}** • Queue: **${queuedVoiceCount}**`,
          ].join('\n'),
          inline: true,
        },
        {
          name: 'AI Chat Provider',
          value: [
            `Provider: **${ai.activeProvider ?? 'Chưa khởi tạo'}**`,
            `Fallback: **${ai.fallbackCount}** • 429: **${ai.rateLimitCount}**`,
          ].join('\n'),
          inline: true,
        },
        {
          name: 'Nhật ký lỗi gần đây',
          value:
            recentErrors.length === 0
              ? '🟢 **0** lỗi trong 100 log gần nhất'
              : `⚠️ **${recentErrors.length}** lỗi gần nhất\nMới nhất · ${latestError?.module ?? 'app'}: \`${(latestError?.msg ?? '').slice(0, 140)}\``,
          inline: false,
        },
      )
      .setFooter({
        text: `correlationId: ${interaction.id} • Khởi chạy từ ${snap.startedAt}`,
      })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};
