import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REST, Routes } from 'discord.js';
import { loadWorkspaceEnvFile } from '@nth/db';
import { createLogger, loadEnv } from '@nth/shared';
import { createCommands } from './commands/index.js';

export interface DeployCommandsOptions {
  token: string;
  clientId: string;
  devGuildId?: string;
  global?: boolean;
  rest?: Pick<REST, 'put'>;
}

/**
 * Register slash commands to the dev guild (when devGuildId is set and global is false)
 * or globally across all guilds via Discord REST API.
 */
export async function deploySlashCommands(options: DeployCommandsOptions): Promise<{
  scope: 'guild' | 'global';
  count: number;
  commandNames: string[];
}> {
  const commands = createCommands();
  const body = [...commands.values()].map((cmd) => cmd.data.toJSON());
  const commandNames = [...commands.keys()];
  const rest = options.rest ?? new REST({ version: '10' }).setToken(options.token);

  const useGuildScope = Boolean(options.devGuildId && !options.global);
  if (useGuildScope && options.devGuildId) {
    await rest.put(
      Routes.applicationGuildCommands(options.clientId, options.devGuildId),
      { body },
    );
    return { scope: 'guild', count: body.length, commandNames };
  }

  await rest.put(Routes.applicationCommands(options.clientId), { body });
  return { scope: 'global', count: body.length, commandNames };
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

async function main(): Promise<void> {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  loadWorkspaceEnvFile(scriptDir);

  const env = loadEnv({
    ...process.env,
    DATABASE_URL:
      process.env.DATABASE_URL?.trim() || 'postgresql://unused:unused@localhost:5432/unused',
  });

  const logger = createLogger('deploy-commands', {
    level: env.LOG_LEVEL,
    writeToFile: false,
  });

  const forceGlobal = process.argv.includes('--global');
  const result = await deploySlashCommands({
    token: env.DISCORD_TOKEN,
    clientId: env.DISCORD_CLIENT_ID,
    devGuildId: env.DISCORD_DEV_GUILD_ID,
    global: forceGlobal,
  });

  logger.info(
    {
      scope: result.scope,
      guildId: result.scope === 'guild' ? env.DISCORD_DEV_GUILD_ID : null,
      count: result.count,
      commands: result.commandNames,
    },
    'Registered Discord slash commands',
  );
}

if (isExecutedDirectly()) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[deploy-commands] Failed: ${message}`);
    process.exitCode = 1;
  });
}
