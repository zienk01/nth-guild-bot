import { Events, type Client } from 'discord.js';
import { startDebugServer, type DebugServerHandle } from '../debug/health-server.js';
import type { BotContext } from '../types.js';

export interface ClientReadyOptions {
  startDebugServer?: typeof startDebugServer;
}

export interface ClientLifecycleHandle {
  getDebugServer: () => DebugServerHandle | undefined;
}

/**
 * Register the Discord ClientReady lifecycle listener (using Events.ClientReady)
 * and Gateway health tracking without syncing slash commands on startup.
 */
export function registerClientReadyHandler(
  client: Client,
  ctx: BotContext,
  options: ClientReadyOptions = {},
): ClientLifecycleHandle {
  const startServer = options.startDebugServer ?? startDebugServer;
  let debugServer: DebugServerHandle | undefined;

  client.once(Events.ClientReady, async (readyClient) => {
    ctx.diagnostics.setGatewayStatus({
      connected: true,
      pingMs: Number.isFinite(readyClient.ws.ping) ? readyClient.ws.ping : null,
      guildCount: readyClient.guilds.cache.size,
    });

    try {
      const latencyMs = await ctx.dbPing();
      ctx.diagnostics.setDbStatus({
        connected: true,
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
      ctx.logger.warn({ err: message }, 'Initial database ping failed on ClientReady');
    }

    try {
      debugServer = await startServer(ctx.diagnostics, {
        host: ctx.env.DEBUG_HTTP_HOST,
        port: ctx.env.DEBUG_HTTP_PORT,
        dbPing: ctx.dbPing,
        logger: ctx.logger,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger.error({ err: message }, 'Failed to start local debug HTTP server');
    }

    ctx.logger.info(
      {
        botTag: readyClient.user.tag,
        botId: readyClient.user.id,
        guildCount: readyClient.guilds.cache.size,
        debugUrl: debugServer?.url ?? null,
      },
      'Bổng Ngoo (Tố Vấn) đã sẵn sàng kết nối Discord Gateway',
    );
  });

  client.on(Events.ShardDisconnect, () => {
    ctx.diagnostics.setGatewayStatus({ connected: false });
  });

  client.on(Events.ShardResume, () => {
    ctx.diagnostics.setGatewayStatus({
      connected: true,
      pingMs: Number.isFinite(client.ws.ping) ? client.ws.ping : null,
      guildCount: client.guilds.cache.size,
    });
  });

  client.on(Events.Error, (err) => {
    ctx.logger.error(
      { err: err instanceof Error ? { message: err.message, stack: err.stack } : String(err) },
      'Discord client gateway error',
    );
  });

  return {
    getDebugServer: () => debugServer,
  };
}
