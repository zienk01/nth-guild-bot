import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearRecentLogs, createLogger } from '@nth/shared';
import { startDebugServer } from '../src/debug/health-server.js';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';

describe('Local Debug HTTP Server', () => {
  let closeServer: (() => Promise<void>) | undefined;

  afterEach(async () => {
    clearRecentLogs();
    if (closeServer) {
      await closeServer();
      closeServer = undefined;
    }
  });

  it('refuses non-loopback hosts such as 0.0.0.0 and LAN IPs', async () => {
    const diag = new RuntimeDiagnostics();

    await expect(startDebugServer(diag, { host: '0.0.0.0', port: 0 })).rejects.toThrow(/loopback/i);
    await expect(startDebugServer(diag, { host: '192.168.1.50', port: 0 })).rejects.toThrow(/loopback/i);
    await expect(startDebugServer(diag, { host: '', port: 0 })).rejects.toThrow(/loopback/i);
  });

  it('serves /health, /debug/status, and /debug/logs on loopback 127.0.0.1', async () => {
    clearRecentLogs();
    const diag = new RuntimeDiagnostics();
    diag.setGatewayStatus({ connected: true, pingMs: 42, guildCount: 1 });
    diag.setSheetsStatus({ enabled: true, pendingGuilds: 2, lastSyncAt: '2026-12-12T08:00:00.000Z', lastError: null });
    diag.setVoiceStatus({ daveReady: true, activeConnections: 1, queuedGuilds: { 'g-1': 3 } });
    diag.setAiStatus({ activeProvider: 'gemini-2.5-flash', fallbackCount: 0, rateLimitCount: 0 });

    const log = createLogger('debug-test', { writeToFile: false });
    log.info({ correlationId: 'c-1' }, 'booted');
    log.error({ correlationId: 'c-2' }, 'sheets transient 429');

    const srv = await startDebugServer(diag, {
      host: '127.0.0.1',
      port: 0,
      dbPing: async () => 5,
    });
    closeServer = srv.close;

    const healthRes = await fetch(`${srv.url}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      status: string;
      uptimeSec: number;
      dbLatencyMs: number | null;
      gateway: { connected: boolean; pingMs: number | null; guildCount: number };
    };
    expect(health.status).toBe('ok');
    expect(typeof health.uptimeSec).toBe('number');
    expect(health.dbLatencyMs).toBe(5);
    expect(health.gateway.pingMs).toBe(42);
    expect(health.gateway.guildCount).toBe(1);

    const statusRes = await fetch(`${srv.url}/debug/status`);
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as {
      subsystems: {
        gateway: unknown;
        db: { connected: boolean; latencyMs: number | null };
        sheets: { pendingGuilds: number };
        voice: { daveReady: boolean };
        ai: { activeProvider: string | null };
      };
    };
    expect(status.subsystems).toHaveProperty('gateway');
    expect(status.subsystems).toHaveProperty('db');
    expect(status.subsystems).toHaveProperty('sheets');
    expect(status.subsystems).toHaveProperty('voice');
    expect(status.subsystems).toHaveProperty('ai');
    expect(status.subsystems.sheets.pendingGuilds).toBe(2);
    expect(status.subsystems.voice.daveReady).toBe(true);
    expect(status.subsystems.ai.activeProvider).toBe('gemini-2.5-flash');

    const allLogsRes = await fetch(`${srv.url}/debug/logs?level=&limit=`);
    expect(allLogsRes.status).toBe(200);
    const allLogsBody = (await allLogsRes.json()) as { logs: Array<{ correlationId?: string; msg: string }> };
    expect(allLogsBody.logs).toHaveLength(2);

    const errLogsRes = await fetch(`${srv.url}/debug/logs?level=error&limit=1`);
    expect(errLogsRes.status).toBe(200);
    const errLogsBody = (await errLogsRes.json()) as { logs: Array<{ correlationId?: string; msg: string }> };
    expect(errLogsBody.logs).toHaveLength(1);
    expect(errLogsBody.logs[0].correlationId).toBe('c-2');
    expect(errLogsBody.logs[0].msg).toBe('sheets transient 429');
  });

  it('reports degraded status on /health when dbPing fails or gateway is disconnected', async () => {
    const diag = new RuntimeDiagnostics();
    diag.setGatewayStatus({ connected: true, pingMs: 25, guildCount: 1 });

    const srv = await startDebugServer(diag, {
      host: 'localhost',
      port: 0,
      dbPing: async () => {
        throw new Error('connection refused');
      },
    });
    closeServer = srv.close;

    const healthRes = await fetch(`${srv.url}/health`);
    expect(healthRes.status).toBe(503);
    const health = (await healthRes.json()) as {
      status: string;
      dbLatencyMs: number | null;
    };
    expect(health.status).toBe('degraded');
    expect(health.dbLatencyMs).toBeNull();
  });

  it('does not eagerly create logs/ on module import and honors runtime LOG_LEVEL in startDebugServer', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'nth-health-import-'));
    const origCwd = process.cwd();
    clearRecentLogs();

    try {
      process.chdir(tempDir);
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('VITEST', '');
      vi.stubEnv('LOG_LEVEL', 'debug');
      vi.resetModules();

      const sharedMod = await import('@nth/shared');
      sharedMod.clearRecentLogs();
      const mod = await import('../src/debug/health-server.js');
      expect(existsSync(join(tempDir, 'logs'))).toBe(false);

      // Update LOG_LEVEL after module import (simulating loadWorkspaceEnvFile before startBot)
      vi.stubEnv('LOG_LEVEL', 'error');
      const diag = new RuntimeDiagnostics();
      diag.setGatewayStatus({ connected: true, pingMs: 10, guildCount: 1 });
      const srv = await mod.startDebugServer(diag, {
        host: '127.0.0.1',
        port: 0,
        dbPing: async () => {
          throw new Error('db down');
        },
      });
      closeServer = srv.close;

      const healthRes = await fetch(`${srv.url}/health`);
      expect(healthRes.status).toBe(503);
      // warn log from dbPing failure must be suppressed because runtime LOG_LEVEL is 'error'
      expect(sharedMod.getRecentLogs({ level: 'warn' })).toHaveLength(0);
    } finally {
      if (closeServer) {
        await closeServer();
        closeServer = undefined;
      }
      process.chdir(origCwd);
      vi.unstubAllEnvs();
      vi.resetModules();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
