import { eq } from 'drizzle-orm';
import { google, type sheets_v4 } from 'googleapis';
import { guilds, type AppDatabase, type EventStatus } from '@nth/db';
import type { AppEnv, EventType } from '@nth/shared';
import type { RuntimeDiagnostics } from '../debug/runtime-state.js';
import type { BotLogger, SheetsSyncScheduler } from '../types.js';
import {
  buildEventRosterSheetRows,
  buildLeaderboardSheetRows,
  buildLedgerSheetRows,
  buildOverviewSheetRows,
  CORE_SHEET_TABS,
  loadGuildExportSnapshot,
} from './excel-export.service.js';

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const DEFAULT_DEBOUNCE_MS = 4000;
const MAX_EVENT_TABS = 10;
const EVENT_TAB_TITLE_REGEX = /^Tran_\d{2}-\d{2}_/;

export interface BackoffOptions {
  retries?: number;
  baseMs?: number;
  maxJitterMs?: number;
}

export interface EventTabCandidate {
  id: string;
  eventType: EventType | string;
  startAt: Date | string;
  pinnedToMainSheet: boolean;
  status?: EventStatus | string;
}

export interface GoogleSheetsApiLike {
  spreadsheets: {
    get(params: { spreadsheetId: string; fields?: string }): Promise<{
      data: {
        sheets?: Array<{
          properties?: { sheetId?: number | null; title?: string | null } | null;
        }> | null;
      };
    }>;
    batchUpdate(params: {
      spreadsheetId: string;
      requestBody: { requests: Array<Record<string, unknown>> };
    }): Promise<unknown>;
    values: {
      batchClear?(params: {
        spreadsheetId: string;
        requestBody: { ranges: string[] };
      }): Promise<unknown>;
      batchUpdate(params: {
        spreadsheetId: string;
        requestBody: {
          valueInputOption: string;
          data: Array<{ range: string; values: Array<Array<string | number | boolean>> }>;
        };
      }): Promise<unknown>;
    };
  };
}

export interface SheetsSyncManagerOptions {
  debounceMs?: number;
  performSync: (guildId: string, eventIds: Set<string>) => Promise<void>;
  diagnostics?: RuntimeDiagnostics;
  logger?: BotLogger;
  enabled?: boolean;
}

export interface SyncGuildSheetsResult {
  skipped: boolean;
  reason?: string;
  spreadsheetId?: string;
  tabCount: number;
  createdTabs: string[];
  prunedTabs: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseStatusNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return null;
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') {
    return null;
  }
  const obj = err as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    response?: { status?: unknown; statusCode?: unknown };
    cause?: unknown;
  };
  const direct =
    parseStatusNumber(obj.status) ??
    parseStatusNumber(obj.statusCode) ??
    parseStatusNumber(obj.code) ??
    parseStatusNumber(obj.response?.status) ??
    parseStatusNumber(obj.response?.statusCode);
  if (direct !== null) {
    return direct;
  }
  if (obj.cause && obj.cause !== err) {
    return extractHttpStatus(obj.cause);
  }
  return null;
}

function isRetryableGoogleError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  return status === 429 || status === 503;
}

/**
 * Execute an async Google Sheets API call with exponential backoff and jitter on HTTP 429 and 503.
 * Never retries non-transient client errors such as 400 or 403.
 */
export async function callWithBackoff<T>(
  fn: () => Promise<T>,
  options: BackoffOptions = {},
): Promise<T> {
  const retries = Math.max(0, options.retries ?? 4);
  const baseMs = Math.max(0, options.baseMs ?? 500);
  const maxJitterMs =
    options.maxJitterMs !== undefined
      ? Math.max(0, options.maxJitterMs)
      : Math.min(250, baseMs);

  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !isRetryableGoogleError(err)) {
        throw err;
      }
      const expDelay = baseMs * 2 ** attempt;
      const jitter = maxJitterMs > 0 ? Math.floor(Math.random() * (maxJitterMs + 1)) : 0;
      attempt += 1;
      await sleep(expDelay + jitter);
    }
  }
}

function toTimestampMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * Select the primary event bound to `Doi_Hinh_Chinh`:
 * (1) pinned event, (2) nearest `BANG_CHIEN*` event (`startAt ASC`), (3) nearest any open event.
 */
export function resolveMainSheetEvent<T extends EventTabCandidate>(
  openEvents: readonly T[],
): T | null {
  const eligible = openEvents.filter(
    (evt) => evt.status !== 'CANCELLED' && evt.status !== 'COMPLETED',
  );
  if (eligible.length === 0) {
    return null;
  }

  const byStartAsc = (a: T, b: T): number =>
    toTimestampMs(a.startAt) - toTimestampMs(b.startAt) || a.id.localeCompare(b.id);

  const pinned = eligible.filter((evt) => evt.pinnedToMainSheet === true).sort(byStartAsc);
  if (pinned[0]) {
    return pinned[0];
  }

  const bangChien = eligible
    .filter((evt) => evt.eventType.startsWith('BANG_CHIEN'))
    .sort(byStartAsc);
  if (bangChien[0]) {
    return bangChien[0];
  }

  return [...eligible].sort(byStartAsc)[0] ?? null;
}

/**
 * Format a safe Google Sheets tab title `Tran_DD-MM_<6chars>` using Vietnam UTC+7 date.
 */
export function buildEventTabName(event: { id: string; startAt: Date | string }): string {
  const utcDate = event.startAt instanceof Date ? event.startAt : new Date(event.startAt);
  const vnDate = new Date(utcDate.getTime() + VIETNAM_OFFSET_MS);
  const dd = String(vnDate.getUTCDate()).padStart(2, '0');
  const mm = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  const sanitizedId = event.id.replace(/[^a-zA-Z0-9_-]/g, '');
  const shortId = (sanitizedId.slice(0, 6) || 'event').slice(0, 6);
  return `Tran_${dd}-${mm}_${shortId}`;
}

function sanitizeSheetCellValue(value: string | number | boolean): string | number | boolean {
  if (typeof value !== 'string') {
    return value;
  }
  // Prevent Google Sheets USER_ENTERED formula evaluation on untrusted leading characters.
  if (/^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

function sanitizeSheetRows(
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean>>,
): Array<Array<string | number | boolean>> {
  return rows.map((row) => row.map(sanitizeSheetCellValue));
}

function formatA1Range(tabName: string, range: string): string {
  const escaped = tabName.replace(/'/g, "''");
  return `'${escaped}'!${range}`;
}

function normalizePrivateKey(rawKey: string): string {
  return rawKey.replace(/\\n/g, '\n').trim();
}

/**
 * Create an authenticated Google Sheets API v4 client using Service Account JWT credentials.
 */
export function createGoogleSheetsClient(
  serviceAccountEmail: string,
  privateKey: string,
): GoogleSheetsApiLike {
  const auth = new google.auth.JWT({
    email: serviceAccountEmail.trim(),
    key: normalizePrivateKey(privateKey),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const sheets: sheets_v4.Sheets = google.sheets({ version: 'v4', auth });

  return {
    spreadsheets: {
      get: (params) => sheets.spreadsheets.get(params),
      batchUpdate: (params) =>
        sheets.spreadsheets.batchUpdate({
          spreadsheetId: params.spreadsheetId,
          requestBody: {
            requests: params.requestBody.requests as sheets_v4.Schema$Request[],
          },
        }),
      values: {
        batchClear: (params) => sheets.spreadsheets.values.batchClear(params),
        batchUpdate: (params) => sheets.spreadsheets.values.batchUpdate(params),
      },
    },
  };
}

interface GuildSyncState {
  pendingEvents: Set<string>;
  dirtySinceStart: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: Promise<void> | null;
  requeueRequested: boolean;
}

/**
 * Per-guild debounced Google Sheets sync coordinator.
 * Coalesces rapid interaction bursts into a single batch sync every 4,000ms and serializes
 * concurrent flushes with an in-flight mutex that triggers at most one follow-up pass.
 */
export class SheetsSyncManager implements SheetsSyncScheduler {
  private readonly debounceMs: number;
  private readonly performSync: (guildId: string, eventIds: Set<string>) => Promise<void>;
  private readonly diagnostics?: RuntimeDiagnostics;
  private readonly logger?: BotLogger;
  private readonly enabled: boolean;
  private readonly guilds = new Map<string, GuildSyncState>();
  private stopped = false;

  constructor(options: SheetsSyncManagerOptions) {
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.performSync = options.performSync;
    this.diagnostics = options.diagnostics;
    this.logger = options.logger;
    this.enabled = options.enabled ?? true;
    this.diagnostics?.setSheetsStatus({ enabled: this.enabled, pendingGuilds: 0 });
  }

  private getOrCreateState(guildId: string): GuildSyncState {
    let state = this.guilds.get(guildId);
    if (!state) {
      state = {
        pendingEvents: new Set<string>(),
        dirtySinceStart: false,
        timer: null,
        inFlight: null,
        requeueRequested: false,
      };
      this.guilds.set(guildId, state);
    }
    return state;
  }

  private countPendingGuilds(): number {
    let count = 0;
    for (const state of this.guilds.values()) {
      if (state.timer !== null || state.inFlight !== null || state.dirtySinceStart) {
        count += 1;
      }
    }
    return count;
  }

  private updatePendingDiagnostics(): void {
    this.diagnostics?.setSheetsStatus({
      enabled: this.enabled,
      pendingGuilds: this.countPendingGuilds(),
    });
  }

  schedule(guildId: string, eventId?: string): void {
    if (this.stopped || !this.enabled) {
      return;
    }

    const state = this.getOrCreateState(guildId);
    if (eventId && eventId.trim().length > 0) {
      state.pendingEvents.add(eventId.trim());
    }
    state.dirtySinceStart = true;

    if (state.inFlight) {
      state.requeueRequested = true;
      this.updatePendingDiagnostics();
      return;
    }

    if (state.timer) {
      clearTimeout(state.timer);
    }

    state.timer = setTimeout(() => {
      state.timer = null;
      void this.runFlushLoop(guildId).catch((err) => {
        this.logger?.warn(
          {
            guildId,
            err: err instanceof Error ? err.message : String(err),
          },
          'Debounced Google Sheets sync failed',
        );
      });
    }, this.debounceMs);

    if (typeof state.timer.unref === 'function') {
      state.timer.unref();
    }

    this.updatePendingDiagnostics();
  }

  async flushNow(guildId: string): Promise<void> {
    if (this.stopped) {
      return;
    }

    const state = this.getOrCreateState(guildId);
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }

    if (state.inFlight) {
      state.requeueRequested = true;
      state.dirtySinceStart = true;
      this.updatePendingDiagnostics();
      await state.inFlight;
      return;
    }

    await this.runFlushLoop(guildId);
  }

  private async runFlushLoop(guildId: string): Promise<void> {
    const state = this.getOrCreateState(guildId);
    if (state.inFlight) {
      state.requeueRequested = true;
      await state.inFlight;
      return;
    }

    const runner = (async () => {
      do {
        if (this.stopped) {
          break;
        }
        const batchEventIds = new Set(state.pendingEvents);
        state.pendingEvents.clear();
        state.requeueRequested = false;
        state.dirtySinceStart = false;
        this.updatePendingDiagnostics();

        try {
          await this.performSync(guildId, batchEventIds);
          this.diagnostics?.setSheetsStatus({
            enabled: this.enabled,
            pendingGuilds: this.countPendingGuilds(),
            lastSyncAt: new Date().toISOString(),
            lastError: null,
          });
        } catch (err) {
          const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
          state.requeueRequested = false;
          state.dirtySinceStart = false;
          this.diagnostics?.setSheetsStatus({
            enabled: this.enabled,
            pendingGuilds: this.countPendingGuilds(),
            lastError: message,
          });
          throw err;
        }
      } while (state.requeueRequested && !this.stopped);
    })();

    state.inFlight = runner;
    this.updatePendingDiagnostics();

    try {
      await runner;
    } finally {
      state.inFlight = null;
      this.updatePendingDiagnostics();
    }
  }

  stop(): void {
    this.stopped = true;
    for (const state of this.guilds.values()) {
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      state.pendingEvents.clear();
      state.dirtySinceStart = false;
      state.requeueRequested = false;
    }
    this.diagnostics?.setSheetsStatus({
      enabled: this.enabled,
      pendingGuilds: 0,
    });
  }
}

/**
 * Synchronize a guild's 4 core tabs (`Tong_Quan_Bang`, `Bang_Tich_Diem`, `Doi_Hinh_Chinh`,
 * `Lich_Su_Giao_Dich`) and up to 10 `Tran_DD-MM_<shortId>` per-event tabs in a single
 * `spreadsheets.values.batchUpdate`.
 */
export async function syncGuildToGoogleSheets(params: {
  db: AppDatabase;
  guildId: string;
  sheetsApi: GoogleSheetsApiLike;
  requireEnabled?: boolean;
}): Promise<SyncGuildSheetsResult> {
  const guildQuery = params.db.select().from(guilds).where(eq(guilds.guildId, params.guildId));
  const guildRows =
    typeof (guildQuery as { limit?: unknown }).limit === 'function'
      ? await guildQuery.limit(1)
      : await guildQuery;
  const guild = guildRows[0];

  if (!guild || !guild.googleSheetId || !guild.sheetSyncEnabled) {
    if (params.requireEnabled) {
      throw new Error(
        !guild
          ? 'Bang hội chưa chạy `/setup init`.'
          : !guild.googleSheetId
            ? 'Bang hội chưa liên kết Google Sheet (`/setup sheet`).'
            : 'Đồng bộ Google Sheets đang tạm tắt (`sheet_sync_enabled = false`).',
      );
    }
    return {
      skipped: true,
      reason: !guild
        ? 'guild_not_found'
        : !guild.googleSheetId
          ? 'sheet_not_linked'
          : 'sheet_sync_disabled',
      tabCount: 0,
      createdTabs: [],
      prunedTabs: [],
    };
  }

  const spreadsheetId = guild.googleSheetId;
  const snapshot = await loadGuildExportSnapshot(params.db, params.guildId);
  const perEventTabs = snapshot.eventTabs.slice(0, MAX_EVENT_TABS);
  const targetTabs = [...CORE_SHEET_TABS, ...perEventTabs.map((t) => t.tabName)];
  const activeEventTabSet = new Set(perEventTabs.map((t) => t.tabName));

  const meta = await callWithBackoff(() =>
    params.sheetsApi.spreadsheets.get({
      spreadsheetId,
      fields: 'sheets.properties(sheetId,title)',
    }),
  );

  const existingSheets = meta.data.sheets ?? [];
  const existingTitles = new Set<string>();
  const existingTranSheets: Array<{ sheetId: number; title: string }> = [];

  for (const sheet of existingSheets) {
    const title = sheet.properties?.title;
    const sheetId = sheet.properties?.sheetId;
    if (!title) {
      continue;
    }
    existingTitles.add(title);
    if (typeof sheetId === 'number' && EVENT_TAB_TITLE_REGEX.test(title)) {
      existingTranSheets.push({ sheetId, title });
    }
  }

  const missingTabs = targetTabs.filter((title) => !existingTitles.has(title));
  const requests: Array<Record<string, unknown>> = [];
  const createdTabs: string[] = [];
  const prunedTabs: string[] = [];

  const staleTranSheets = existingTranSheets.filter((s) => !activeEventTabSet.has(s.title));
  const totalTranAfterCreate =
    existingTranSheets.length +
    missingTabs.filter((t) => EVENT_TAB_TITLE_REGEX.test(t)).length;
  const excessCount = Math.max(0, totalTranAfterCreate - MAX_EVENT_TABS);

  for (const stale of staleTranSheets.slice(0, excessCount)) {
    prunedTabs.push(stale.title);
    requests.push({
      deleteSheet: {
        sheetId: stale.sheetId,
      },
    });
  }

  for (const title of missingTabs) {
    createdTabs.push(title);
    requests.push({
      addSheet: {
        properties: {
          title,
          gridProperties: { frozenRowCount: 1 },
        },
      },
    });
  }

  if (requests.length > 0) {
    await callWithBackoff(() =>
      params.sheetsApi.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests },
      }),
    );
  }

  const valueRanges: Array<{ range: string; values: Array<Array<string | number | boolean>> }> = [
    {
      range: formatA1Range('Tong_Quan_Bang', 'A1'),
      values: sanitizeSheetRows(buildOverviewSheetRows(snapshot)),
    },
    {
      range: formatA1Range('Bang_Tich_Diem', 'A1'),
      values: sanitizeSheetRows(buildLeaderboardSheetRows(snapshot)),
    },
    {
      range: formatA1Range('Doi_Hinh_Chinh', 'A1'),
      values: sanitizeSheetRows(buildEventRosterSheetRows(snapshot.mainEvent)),
    },
    {
      range: formatA1Range('Lich_Su_Giao_Dich', 'A1'),
      values: sanitizeSheetRows(buildLedgerSheetRows(snapshot)),
    },
    ...perEventTabs.map((evtTab) => ({
      range: formatA1Range(evtTab.tabName, 'A1'),
      values: sanitizeSheetRows(buildEventRosterSheetRows(evtTab)),
    })),
  ];

  if (typeof params.sheetsApi.spreadsheets.values.batchClear === 'function') {
    await callWithBackoff(() =>
      params.sheetsApi.spreadsheets.values.batchClear!({
        spreadsheetId,
        requestBody: {
          ranges: targetTabs.map((tab) => formatA1Range(tab, 'A1:Z')),
        },
      }),
    );
  }

  await callWithBackoff(() =>
    params.sheetsApi.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: 'USER_ENTERED',
        data: valueRanges,
      },
    }),
  );

  return {
    skipped: false,
    spreadsheetId,
    tabCount: targetTabs.length,
    createdTabs,
    prunedTabs,
  };
}

/**
 * Build the runtime `SheetsSyncManager` wired to PostgreSQL, Google Service Account JWT auth,
 * and `RuntimeDiagnostics`.
 */
export function createSheetsSyncManager(options: {
  db: AppDatabase;
  env: Pick<AppEnv, 'GOOGLE_SERVICE_ACCOUNT_EMAIL' | 'GOOGLE_PRIVATE_KEY'>;
  diagnostics: RuntimeDiagnostics;
  logger: BotLogger;
  debounceMs?: number;
}): SheetsSyncManager {
  const email = options.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const privateKey = options.env.GOOGLE_PRIVATE_KEY?.trim();
  const hasCredentials = Boolean(email && privateKey);

  const sheetsApi =
    hasCredentials && email && privateKey
      ? createGoogleSheetsClient(email, privateKey)
      : null;

  return new SheetsSyncManager({
    debounceMs: options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
    diagnostics: options.diagnostics,
    logger: options.logger,
    enabled: hasCredentials,
    performSync: async (guildId) => {
      if (!sheetsApi) {
        throw new Error(
          'Chưa cấu hình GOOGLE_SERVICE_ACCOUNT_EMAIL hoặc GOOGLE_PRIVATE_KEY trong .env.',
        );
      }
      const res = await syncGuildToGoogleSheets({
        db: options.db,
        guildId,
        sheetsApi,
      });
      if (!res.skipped) {
        options.logger.info(
          {
            guildId,
            spreadsheetId: res.spreadsheetId,
            tabCount: res.tabCount,
            createdTabs: res.createdTabs.length,
          },
          'Synced guild snapshot to Google Sheets',
        );
      }
    },
  });
}
