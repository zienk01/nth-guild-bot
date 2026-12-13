import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Events } from 'discord.js';
import { createDb, loadWorkspaceEnvFile } from '@nth/db';
import { createLogger, loadEnv } from '@nth/shared';
import { createDiscordClient } from './client.js';
import { createCommandRegistry } from './commands/index.js';
import { RuntimeDiagnostics } from './debug/runtime-state.js';
import { registerClientReadyHandler } from './events/clientReady.js';
import { routeInteraction } from './events/interactionCreate.js';
import { handlePrefixMessage } from './events/messageCreate.js';
import { PrefixCache } from './services/prefix.service.js';
import { startScheduler } from './services/scheduler.service.js';
import { createSheetsSyncManager } from './services/sheets-sync.service.js';
import { startWebSyncPoller } from './services/web-sync.service.js';
import type { BotContext } from './types.js';

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

export async function startBot(): Promise<{ shutdown: (signal: string) => Promise<void> }> {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  loadWorkspaceEnvFile(moduleDir);

  const env = loadEnv(process.env);
  const logger = createLogger('bot', { level: env.LOG_LEVEL });
  const dbHandle = createDb(env.DATABASE_URL);
  const diagnostics = new RuntimeDiagnostics();
  const sheetsSync = createSheetsSyncManager({
    db: dbHandle.db,
    env,
    diagnostics,
    logger,
  });
  const registry = createCommandRegistry();
  const prefixCache = new PrefixCache();

  const ctx: BotContext = {
    env,
    db: dbHandle.db,
    dbPing: dbHandle.ping,
    logger,
    diagnostics,
    commands: registry.commands,
    buttonHandlers: registry.buttonHandlers,
    selectHandlers: registry.selectHandlers,
    modalHandlers: registry.modalHandlers,
    sheetsSync,
    prefixCache,
    iconsDir: resolve(moduleDir, '../../../assets/class-icons'),
  };

  const client = createDiscordClient();
  const lifecycle = registerClientReadyHandler(client, ctx);

  client.on(Events.InteractionCreate, (interaction) => {
    void routeInteraction(interaction, ctx);
  });

  client.on(Events.MessageCreate, (message) => {
    void handlePrefixMessage(message, ctx);
  });

  let webSyncPoller: { stop: () => void } | undefined;
  let scheduler: { stop: () => void } | undefined;
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down Bổng Ngoo gracefully');
    diagnostics.setGatewayStatus({ connected: false });

    if (scheduler) {
      try {
        scheduler.stop();
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'Failed to stop Asia/Ho_Chi_Minh scheduler during shutdown',
        );
      }
    }

    if (webSyncPoller) {
      try {
        webSyncPoller.stop();
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'Failed to stop web_sync_jobs poller during shutdown',
        );
      }
    }

    try {
      sheetsSync.stop();
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Failed to stop Google Sheets sync manager during shutdown',
      );
    }

    const debugServer = lifecycle.getDebugServer();
    if (debugServer) {
      try {
        await debugServer.close();
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'Failed to close debug HTTP server during shutdown',
        );
      }
    }

    try {
      client.destroy();
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Failed to destroy Discord client during shutdown',
      );
    }

    try {
      await dbHandle.close();
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Failed to close PostgreSQL pool during shutdown',
      );
    }

    logger.info({ signal }, 'Graceful shutdown complete');
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    void shutdown(signal).finally(() => {
      process.exit(0);
    });
  };

  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);

  try {
    await client.login(env.DISCORD_TOKEN);
    webSyncPoller = startWebSyncPoller(ctx, client);
    scheduler = startScheduler(ctx, client);
  } catch (err) {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
    await shutdown('LOGIN_FAILURE');
    throw err;
  }

  return { shutdown };
}

if (isExecutedDirectly()) {
  startBot().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[bot] Fatal startup error: ${message}`);
    process.exitCode = 1;
  });
}
