import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createLogger, getRecentLogs } from '@nth/shared';
import type { BotLogger } from '../types.js';
import type { RuntimeDiagnostics } from './runtime-state.js';

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export interface DebugServerOptions {
  host: string;
  port: number;
  dbPing?: () => Promise<number>;
  logger?: BotLogger;
}

export interface DebugServerHandle {
  url: string;
  close: () => Promise<void>;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function parseLimit(rawLimit: string | null): number | undefined {
  if (!rawLimit || rawLimit.trim() === '') {
    return undefined;
  }
  const parsed = Number(rawLimit);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined;
  }
  return Math.floor(parsed);
}

async function handleHealth(
  res: ServerResponse,
  diagnostics: RuntimeDiagnostics,
  dbPing: (() => Promise<number>) | undefined,
  log: BotLogger,
): Promise<void> {
  let dbLatencyMs: number | null = null;
  let dbOk = false;

  if (dbPing) {
    try {
      dbLatencyMs = await dbPing();
      dbOk = Number.isFinite(dbLatencyMs);
      diagnostics.setDbStatus({
        connected: dbOk,
        latencyMs: dbLatencyMs,
        lastError: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      diagnostics.setDbStatus({
        connected: false,
        latencyMs: null,
        lastError: message,
      });
      log.warn({ err: message }, 'health check dbPing failed');
    }
  } else {
    const preSnap = diagnostics.snapshot();
    dbOk = preSnap.subsystems.db.connected;
    dbLatencyMs = preSnap.subsystems.db.latencyMs;
  }

  const snap = diagnostics.snapshot();
  const status = dbOk && snap.gateway.connected ? 'ok' : 'degraded';
  sendJson(res, status === 'ok' ? 200 : 503, {
    status,
    uptimeSec: snap.uptimeSec,
    dbLatencyMs,
    gateway: snap.gateway,
  });
}

function handleDebugStatus(res: ServerResponse, diagnostics: RuntimeDiagnostics): void {
  const snap = diagnostics.snapshot();
  const status = snap.gateway.connected && snap.subsystems.db.connected ? 'ok' : 'degraded';
  sendJson(res, 200, {
    status,
    startedAt: snap.startedAt,
    uptimeSec: snap.uptimeSec,
    subsystems: snap.subsystems,
  });
}

function handleDebugLogs(res: ServerResponse, requestUrl: URL): void {
  const rawLevel = requestUrl.searchParams.get('level');
  const level = rawLevel && rawLevel.trim() !== '' ? rawLevel.trim() : undefined;
  const limit = parseLimit(requestUrl.searchParams.get('limit'));
  const logs = getRecentLogs({ level, limit });
  sendJson(res, 200, {
    count: logs.length,
    logs,
  });
}

/**
 * Start the localhost-only HTTP diagnostics server exposing /health, /debug/status, and /debug/logs.
 * Rejects any non-loopback host binding for security.
 */
export async function startDebugServer(
  diagnostics: RuntimeDiagnostics,
  options: DebugServerOptions,
): Promise<DebugServerHandle> {
  const normalizedHost = options.host.trim().toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTS.has(normalizedHost)) {
    throw new Error(
      `Refusing to bind debug HTTP server to non-loopback host "${options.host}". Allowed hosts: 127.0.0.1, localhost, ::1.`,
    );
  }

  const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  const log = options.logger
    ? typeof options.logger.child === 'function'
      ? options.logger.child({ module: 'debug-http' })
      : options.logger
    : createLogger('debug-http', { writeToFile: !isTestEnv });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }

      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (requestUrl.pathname === '/health') {
        await handleHealth(res, diagnostics, options.dbPing, log);
        return;
      }
      if (requestUrl.pathname === '/debug/status') {
        handleDebugStatus(res, diagnostics);
        return;
      }
      if (requestUrl.pathname === '/debug/logs') {
        handleDebugLogs(res, requestUrl);
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    })().catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      log.error({ err: message }, 'Unhandled error in debug HTTP request handler');
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal Server Error' });
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options.port, normalizedHost);
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to resolve bound debug HTTP server address.');
  }

  const hostForUrl = addr.address === '::1' ? '[::1]' : normalizedHost === 'localhost' ? 'localhost' : addr.address;
  const url = `http://${hostForUrl}:${addr.port}`;

  return {
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
        server.closeAllConnections?.();
      }),
  };
}
