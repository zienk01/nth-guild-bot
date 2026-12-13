import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearRecentLogs, createLogger, getRecentLogs, loadEnv } from '../src/index.js';

describe('loadEnv', () => {
  it('rejects missing required variables (DISCORD_TOKEN, DISCORD_CLIENT_ID, DATABASE_URL)', () => {
    expect(() => loadEnv({})).toThrow(/DISCORD_TOKEN/);
    expect(() =>
      loadEnv({
        DISCORD_TOKEN: 'token-only',
      }),
    ).toThrow(/DISCORD_CLIENT_ID/);
    expect(() =>
      loadEnv({
        DISCORD_TOKEN: 'token-only',
        DISCORD_CLIENT_ID: '123456',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('accepts minimal valid env with expected defaults', () => {
    const env = loadEnv({
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: '123456',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/nth',
      GOOGLE_TEST_SHEET_ID: '',
    });

    expect(env.DISCORD_TOKEN).toBe('test-token');
    expect(env.DISCORD_CLIENT_ID).toBe('123456');
    expect(env.DATABASE_URL).toBe('postgresql://user:pass@localhost:5432/nth');
    expect(env.DEBUG_HTTP_HOST).toBe('127.0.0.1');
    expect(env.DEBUG_HTTP_PORT).toBe(3099);
    expect(env.DEFAULT_TIMEZONE).toBe('Asia/Ho_Chi_Minh');
    expect(env.LOG_LEVEL).toBe('debug');
    expect(env.GOOGLE_TEST_SHEET_ID).toBeUndefined();
  });

  it('parses custom overrides cleanly', () => {
    const env = loadEnv({
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
      DEBUG_HTTP_HOST: 'localhost',
      DEBUG_HTTP_PORT: '4010',
      DEFAULT_TIMEZONE: 'UTC',
      DISCORD_TOKEN: 'prod-token',
      DISCORD_CLIENT_ID: '999',
      DATABASE_URL: 'postgres://user:pass@pooler.supabase.com:6543/postgres',
      TTS_FALLBACK_ENABLED: 'false',
    });

    expect(env.NODE_ENV).toBe('production');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.DEBUG_HTTP_HOST).toBe('localhost');
    expect(env.DEBUG_HTTP_PORT).toBe(4010);
    expect(env.DEFAULT_TIMEZONE).toBe('UTC');
    expect(env.TTS_FALLBACK_ENABLED).toBe(false);
  });
});

describe('structured logger & ring buffer', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    clearRecentLogs();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records structured logs with correlationId, module, and durationMs and filters by level/limit', () => {
    clearRecentLogs();
    const log = createLogger('roster', { writeToFile: false });

    log.info({ correlationId: 'int-1', durationMs: 12 }, 'roster fetched');
    log.warn({ correlationId: 'int-2', guildId: 'g-1' }, 'roster near capacity');
    log.error({ correlationId: 'int-99', guildId: 'g-1', durationMs: 45 }, 'signup failed');

    const errorEntries = getRecentLogs({ level: 'error', limit: 10 });
    expect(errorEntries).toHaveLength(1);
    expect(errorEntries[0].module).toBe('roster');
    expect(errorEntries[0].correlationId).toBe('int-99');
    expect(errorEntries[0].durationMs).toBe(45);
    expect(errorEntries[0].msg).toBe('signup failed');

    const allEntries = getRecentLogs();
    expect(allEntries).toHaveLength(3);
  });

  it('caps the in-memory ring buffer at 100 entries when writing more than 100 logs', () => {
    clearRecentLogs();
    const log = createLogger('stress-test', { writeToFile: false });

    for (let i = 0; i < 125; i++) {
      log.info({ correlationId: `corr-${i}` }, `event-${i}`);
    }

    const capped = getRecentLogs({ limit: 200 });
    expect(capped).toHaveLength(100);
    expect(capped[0].msg).toBe('event-25');
    expect(capped[99].msg).toBe('event-124');

    const latestTen = getRecentLogs({ limit: 10 });
    expect(latestTen).toHaveLength(10);
    expect(latestTen[0].msg).toBe('event-115');
    expect(latestTen[9].msg).toBe('event-124');
  });

  it('redacts sensitive fields including DISCORD_TOKEN, DATABASE_URL, GOOGLE_PRIVATE_KEY, and GEMINI_API_KEY', () => {
    clearRecentLogs();
    const log = createLogger('security', { writeToFile: false });

    log.info(
      {
        correlationId: 'sec-1',
        DISCORD_TOKEN: 'super-secret-discord-token',
        DATABASE_URL: 'postgresql://admin:supersecret@db.host:5432/nth',
        GOOGLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----',
        GEMINI_API_KEY: 'AIzaSySecretKey123',
        nested: {
          DISCORD_TOKEN: 'nested-secret-token',
          DATABASE_URL: 'postgresql://nested:secret@db.host/nth',
        },
        safeField: 'visible-value',
      },
      'config snapshot',
    );

    const entries = getRecentLogs({ limit: 1 });
    expect(entries).toHaveLength(1);
    const serialized = JSON.stringify(entries[0]);
    expect(serialized).not.toContain('super-secret-discord-token');
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('BEGIN PRIVATE KEY');
    expect(serialized).not.toContain('AIzaSySecretKey123');
    expect(serialized).not.toContain('nested-secret-token');
    expect(entries[0].DISCORD_TOKEN).toBe('[REDACTED]');
    expect(entries[0].DATABASE_URL).toBe('[REDACTED]');
    expect(entries[0].GOOGLE_PRIVATE_KEY).toBe('[REDACTED]');
    expect(entries[0].GEMINI_API_KEY).toBe('[REDACTED]');
    expect(entries[0].safeField).toBe('visible-value');
  });

  it('writes NDJSON to bot.ndjson and errors (>= 50) to error.ndjson when writeToFile is enabled', () => {
    clearRecentLogs();
    const dir = mkdtempSync(join(tmpdir(), 'nth-logs-'));
    tempDirs.push(dir);
    const nestedLogDir = join(dir, 'logs');

    const log = createLogger('file-sink', { logDir: nestedLogDir, writeToFile: true });
    log.info({ correlationId: 'f-1' }, 'info message');
    log.error({ correlationId: 'f-2' }, 'error message');

    const botFile = join(nestedLogDir, 'bot.ndjson');
    const errorFile = join(nestedLogDir, 'error.ndjson');
    expect(existsSync(botFile)).toBe(true);
    expect(existsSync(errorFile)).toBe(true);

    const botLines = readFileSync(botFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const errorLines = readFileSync(errorFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(botLines).toHaveLength(2);
    expect(errorLines).toHaveLength(1);
    expect(errorLines[0].correlationId).toBe('f-2');
    expect(errorLines[0].module).toBe('file-sink');
  });

  it('degrades safely to ring buffer without throwing when logDir cannot be created', () => {
    clearRecentLogs();
    const dir = mkdtempSync(join(tmpdir(), 'nth-logs-blocked-dir-'));
    tempDirs.push(dir);
    const blockingFile = join(dir, 'not-a-directory');
    writeFileSync(blockingFile, 'occupied', 'utf8');

    const log = createLogger('unwritable-dir', { logDir: blockingFile, writeToFile: true });
    expect(() => {
      log.info({ correlationId: 'u-1' }, 'still captured in ring buffer');
      log.error({ correlationId: 'u-2' }, 'error still captured in ring buffer');
    }).not.toThrow();

    const entries = getRecentLogs({ limit: 10 });
    expect(entries).toHaveLength(2);
    expect(entries[0].msg).toBe('still captured in ring buffer');
    expect(entries[1].msg).toBe('error still captured in ring buffer');
  });

  it('degrades safely to ring buffer without throwing when appendFileSync fails on target log file', () => {
    clearRecentLogs();
    const dir = mkdtempSync(join(tmpdir(), 'nth-logs-blocked-file-'));
    tempDirs.push(dir);
    const logDir = join(dir, 'logs');
    mkdirSync(join(logDir, 'bot.ndjson'), { recursive: true });
    mkdirSync(join(logDir, 'error.ndjson'), { recursive: true });

    const log = createLogger('unwritable-file', { logDir, writeToFile: true });
    expect(() => {
      log.info({ correlationId: 'f-blocked-1' }, 'ring buffer info survives');
      log.error({ correlationId: 'f-blocked-2' }, 'ring buffer error survives');
    }).not.toThrow();

    const entries = getRecentLogs({ limit: 10 });
    expect(entries).toHaveLength(2);
    expect(entries[0].correlationId).toBe('f-blocked-1');
    expect(entries[1].correlationId).toBe('f-blocked-2');
  });
});
