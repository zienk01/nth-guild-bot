import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import pino from 'pino';
import pinoPretty from 'pino-pretty';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'silent';

export interface LogEntry {
  time: number;
  level: number;
  levelLabel: string;
  module: string;
  correlationId?: string;
  durationMs?: number;
  msg: string;
  [key: string]: unknown;
}

export interface CreateLoggerOptions {
  logDir?: string;
  writeToFile?: boolean;
  level?: string;
}

export interface LogFilter {
  level?: string;
  limit?: number;
}

const RING_BUFFER_CAPACITY = 100;
const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ROTATED_FILES = 3;

const LEVEL_NUMBERS: Record<string, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Infinity,
};

const SENSITIVE_KEYS = [
  'DISCORD_TOKEN',
  'DATABASE_URL',
  'GOOGLE_PRIVATE_KEY',
  'GEMINI_API_KEY',
  'CLOUDFLARE_API_TOKEN',
  'DISCORD_CLIENT_SECRET',
  'AUTH_SECRET',
  'discordToken',
  'databaseUrl',
  'googlePrivateKey',
  'geminiApiKey',
  'cloudflareApiToken',
  'authorization',
];

const REDACT_PATHS = SENSITIVE_KEYS.flatMap((key) => [
  key,
  `*.${key}`,
  `*.*.${key}`,
]);

const recentLogs: LogEntry[] = [];

function numberToLevelLabel(levelNum: number): string {
  if (levelNum >= 60) return 'fatal';
  if (levelNum >= 50) return 'error';
  if (levelNum >= 40) return 'warn';
  if (levelNum >= 30) return 'info';
  if (levelNum >= 20) return 'debug';
  return 'trace';
}

function pushRingEntry(entry: LogEntry): void {
  recentLogs.push(entry);
  if (recentLogs.length > RING_BUFFER_CAPACITY) {
    recentLogs.splice(0, recentLogs.length - RING_BUFFER_CAPACITY);
  }
}

const ringBufferStream: pino.DestinationStream = {
  write(chunk: string): void {
    const lines = chunk.split('\n');
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const levelNum = typeof parsed.level === 'number' ? parsed.level : 30;
        const entry: LogEntry = {
          ...parsed,
          time: typeof parsed.time === 'number' ? parsed.time : Date.now(),
          level: levelNum,
          levelLabel: numberToLevelLabel(levelNum),
          module: typeof parsed.module === 'string' ? parsed.module : 'app',
          msg: typeof parsed.msg === 'string' ? parsed.msg : '',
        };
        pushRingEntry(entry);
      } catch {
        // Ignore malformed lines
      }
    }
  },
};

function rotateIfNeeded(filePath: string): void {
  try {
    if (!existsSync(filePath)) return;
    const stats = statSync(filePath);
    if (stats.size < MAX_LOG_FILE_BYTES) return;
    for (let index = MAX_ROTATED_FILES; index >= 1; index--) {
      const src = index === 1 ? filePath : `${filePath}.${index - 1}`;
      const dst = `${filePath}.${index}`;
      if (existsSync(src)) {
        renameSync(src, dst);
      }
    }
  } catch {
    // Best-effort log rotation; never fail a log write
  }
}

function createNdjsonFileStream(filePath: string): pino.DestinationStream {
  let fileSinkDisabled = false;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
  } catch {
    // Best-effort directory creation; degrade safely to console + ring buffer
    fileSinkDisabled = true;
  }

  return {
    write(chunk: string): void {
      if (fileSinkDisabled) {
        return;
      }
      try {
        rotateIfNeeded(filePath);
        appendFileSync(filePath, chunk, 'utf8');
      } catch {
        // Best-effort file write; degrade safely to console + ring buffer
        fileSinkDisabled = true;
      }
    },
  };
}

function createConsoleStream(): pino.DestinationStream {
  if (process.env.NODE_ENV === 'production') {
    return {
      write(chunk: string): void {
        process.stdout.write(chunk);
      },
    };
  }
  // Format synchronously via prettyFactory so tests never spawn background worker threads.
  const formatPretty = pinoPretty.prettyFactory({
    colorize: true,
    translateTime: 'SYS:HH:MM:ss.l',
    ignore: 'pid,hostname',
  });
  return {
    write(chunk: string): void {
      process.stdout.write(formatPretty(chunk));
    },
  };
}

/**
 * Create a module-scoped Pino structured logger with redaction, console output,
 * rotating NDJSON file sinks, and the shared 100-entry in-memory ring buffer.
 */
export function createLogger(
  moduleName: string,
  options: CreateLoggerOptions = {},
): pino.Logger {
  const level = (options.level ?? process.env.LOG_LEVEL ?? 'debug').toLowerCase();
  const logDir = options.logDir ?? 'logs';
  const writeToFile = options.writeToFile ?? true;
  const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);

  const streams: pino.StreamEntry[] = [
    { level: level as pino.Level, stream: ringBufferStream },
  ];

  if (!isTestEnv) {
    streams.push({ level: level as pino.Level, stream: createConsoleStream() });
  }

  if (writeToFile) {
    streams.push({
      level: level as pino.Level,
      stream: createNdjsonFileStream(join(logDir, 'bot.ndjson')),
    });
    streams.push({
      level: 'error',
      stream: createNdjsonFileStream(join(logDir, 'error.ndjson')),
    });
  }

  return pino(
    {
      level,
      base: { module: moduleName },
      redact: {
        paths: REDACT_PATHS,
        censor: '[REDACTED]',
      },
    },
    pino.multistream(streams),
  );
}

/**
 * Read recent structured log entries from the 100-entry in-memory ring buffer.
 */
export function getRecentLogs(filter: LogFilter = {}): LogEntry[] {
  const normalizedLevel = filter.level?.trim().toLowerCase();
  let entries = recentLogs;

  if (normalizedLevel) {
    const threshold = LEVEL_NUMBERS[normalizedLevel];
    if (threshold === undefined) {
      return [];
    }
    entries = entries.filter((entry) => entry.level >= threshold);
  }

  const limit =
    typeof filter.limit === 'number' && Number.isFinite(filter.limit) && filter.limit >= 0
      ? Math.floor(filter.limit)
      : RING_BUFFER_CAPACITY;

  if (limit === 0) {
    return [];
  }

  return entries.slice(-limit);
}

/**
 * Clear all entries from the shared in-memory ring buffer.
 */
export function clearRecentLogs(): void {
  recentLogs.length = 0;
}
