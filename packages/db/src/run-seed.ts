import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@nth/shared';
import { loadDatabaseCliEnv } from './cli-env.js';
import { createDb } from './client.js';
import { DEFAULT_NTH_CLASSES, seedGuildDefaults } from './seed.js';

async function main(): Promise<void> {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const env = loadDatabaseCliEnv(scriptDir);

  const log = createLogger('db-seed', { level: env.LOG_LEVEL, writeToFile: false });
  const guildId = process.argv[2]?.trim() || env.DISCORD_DEV_GUILD_ID || 'default-dev-guild';
  const guildName = process.argv[3]?.trim() || 'NTH Guild';

  const handle = createDb(env.DATABASE_URL);
  try {
    const latencyMs = await handle.ping();
    await seedGuildDefaults(handle.db, guildId, guildName);
    log.info(
      { guildId, guildName, classCount: DEFAULT_NTH_CLASSES.length, latencyMs },
      'Seeded guild defaults and 10 Nghịch Thủy Hàn classes',
    );
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[db:seed] Failed: ${message}`);
  process.exitCode = 1;
});
