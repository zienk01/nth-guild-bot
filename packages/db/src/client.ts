import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export type AppDatabase = PostgresJsDatabase<typeof schema>;

export const REQUIRED_TABLE_NAMES = [
  'guilds',
  'game_classes',
  'member_profiles',
  'events',
  'event_signups',
  'event_squads',
  'squad_assignments',
  'guild_point_ledger',
  'tts_settings',
  'tts_dictionary',
  'ai_settings',
  'web_sync_jobs',
] as const;

export interface DbHandle {
  db: AppDatabase;
  sql: postgres.Sql;
  close: () => Promise<void>;
  ping: () => Promise<number>;
}

function shouldRequireSupabaseSsl(databaseUrl: string): boolean {
  try {
    const parsed = new URL(databaseUrl);
    const explicitSsl = (
      parsed.searchParams.get('sslmode') ??
      parsed.searchParams.get('ssl') ??
      ''
    ).toLowerCase();
    if (explicitSsl !== '') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.supabase.com') || host.endsWith('.supabase.co');
  } catch {
    return false;
  }
}

/**
 * Build postgres.js connection options enforcing `{ prepare: false }` for
 * Supabase Supavisor Transaction Pooler (port 6543) compatibility.
 */
export function buildPostgresOptions(databaseUrl: string): postgres.Options<{}> {
  const options: postgres.Options<{}> = {
    prepare: false,
    max: 10,
    idle_timeout: 20,
  };

  if (shouldRequireSupabaseSsl(databaseUrl)) {
    options.ssl = 'require';
  }

  return options;
}

/**
 * Create a Drizzle ORM + postgres.js handle with lifecycle and health helpers.
 */
export function createDb(databaseUrl: string): DbHandle {
  const sql = postgres(databaseUrl, buildPostgresOptions(databaseUrl));
  const db = drizzle(sql, { schema });

  return {
    db,
    sql,
    close: async () => {
      await sql.end({ timeout: 5 });
    },
    ping: async () => {
      const startedAt = performance.now();
      await sql`SELECT 1`;
      return Math.max(0, Math.round(performance.now() - startedAt));
    },
  };
}
