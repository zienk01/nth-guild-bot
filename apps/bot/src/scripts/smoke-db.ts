import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, loadDatabaseCliEnv, REQUIRED_TABLE_NAMES } from '@nth/db';
import { createLogger } from '@nth/shared';

async function main(): Promise<void> {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const env = loadDatabaseCliEnv(scriptDir);

  const log = createLogger('smoke-db', { level: env.LOG_LEVEL, writeToFile: false });
  const handle = createDb(env.DATABASE_URL);

  try {
    const latencyMs = await handle.ping();
    const rows = await handle.sql<{ table_name: string }[]>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
    `;

    const existingTables = new Set(rows.map((row) => row.table_name));
    const missingTables = REQUIRED_TABLE_NAMES.filter((name) => !existingTables.has(name));

    if (missingTables.length > 0) {
      log.error(
        { latencyMs, missingTables, foundCount: existingTables.size },
        'Database schema verification failed: missing required tables (run npm run db:push)',
      );
      process.exitCode = 1;
      return;
    }

    log.info(
      { latencyMs, verifiedTables: REQUIRED_TABLE_NAMES.length },
      'Database connectivity and 12-table schema verified',
    );
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[smoke:db] Failed: ${message}`);
  process.exitCode = 1;
});
