import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { loadEnv, type AppEnv } from '@nth/shared';

/**
 * Search upward from the given start directory (and process.cwd()) for a `.env`
 * file and load the first match into `process.env`.
 */
export function loadWorkspaceEnvFile(startDir: string = process.cwd()): string | undefined {
  const roots = [process.cwd(), startDir];

  for (const root of roots) {
    let current = resolve(root);
    for (let depth = 0; depth < 6; depth++) {
      const candidate = join(current, '.env');
      if (existsSync(candidate)) {
        loadEnvFile(candidate);
        return candidate;
      }
      const parent = dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }

  return undefined;
}

/**
 * Load `.env` if present and validate `DATABASE_URL` + logging config via `@nth/shared` `loadEnv`
 * without requiring Discord credentials for database-only CLI scripts.
 */
export function loadDatabaseCliEnv(startDir?: string): AppEnv {
  loadWorkspaceEnvFile(startDir);
  return loadEnv({
    ...process.env,
    DISCORD_TOKEN: process.env.DISCORD_TOKEN || 'unused-for-db-cli',
    DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID || 'unused-for-db-cli',
  });
}
