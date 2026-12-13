import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asc, eq } from 'drizzle-orm';
import type { Client } from 'discord.js';
import { webSyncJobs, type AppDatabase, type WebSyncJobRow } from '@nth/db';
import { toAppEmojiManager } from '../commands/helpers.js';
import type { BotContext, BotLogger, SheetsSyncScheduler } from '../types.js';
import { replaceClassLogo, syncDefaultApplicationEmojis } from './emoji-sync.service.js';
import { refreshEventMessage } from './roster.service.js';

const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_BATCH_LIMIT = 20;
const MAX_REMOTE_LOGO_BYTES = 4 * 1024 * 1024;
const DEFAULT_ICONS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../assets/class-icons',
);

export interface WebSyncProcessorDeps {
  db: AppDatabase;
  client: Pick<Client, 'channels' | 'application'>;
  logger: BotLogger;
  sheetsSync?: SheetsSyncScheduler;
  iconsDir?: string;
  refreshEventMessage?: (
    client: Pick<Client, 'channels'>,
    db: AppDatabase,
    eventId: string,
  ) => Promise<void>;
  syncClassEmojis?: (guildId: string, job: WebSyncJobRow) => Promise<unknown>;
  now?: () => Date;
  batchLimit?: number;
}

function resolveJobEventId(job: WebSyncJobRow): string | null {
  if (job.eventId && job.eventId.trim().length > 0) {
    return job.eventId.trim();
  }
  const payloadEventId = job.payload?.eventId;
  if (typeof payloadEventId === 'string' && payloadEventId.trim().length > 0) {
    return payloadEventId.trim();
  }
  return null;
}

async function runClassEmojiSyncJob(
  deps: WebSyncProcessorDeps,
  job: WebSyncJobRow,
): Promise<void> {
  if (deps.syncClassEmojis) {
    await deps.syncClassEmojis(job.guildId, job);
    return;
  }

  const appEmojis = deps.client.application?.emojis;
  if (!appEmojis) {
    throw new Error('Discord Application Emojis manager is unavailable');
  }

  const manager = toAppEmojiManager(appEmojis);
  const classCode =
    typeof job.payload?.classCode === 'string' ? job.payload.classCode.trim() : '';
  const imageBase64 =
    typeof job.payload?.imageBase64 === 'string' ? job.payload.imageBase64.trim() : '';
  const imageUrl =
    typeof job.payload?.imageUrl === 'string' ? job.payload.imageUrl.trim() : '';

  if (classCode && imageBase64) {
    const buffer = Buffer.from(imageBase64, 'base64');
    await replaceClassLogo(manager, deps.db, job.guildId, classCode, buffer, deps.logger);
    return;
  }

  if (classCode && imageUrl) {
    const parsedUrl = new URL(imageUrl);
    if (parsedUrl.protocol !== 'https:') {
      throw new Error('Class logo imageUrl must use HTTPS');
    }
    const response = await fetch(parsedUrl.toString(), {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch class logo from URL (HTTP ${response.status})`);
    }
    const contentLengthHeader = response.headers?.get?.('content-length');
    if (contentLengthHeader) {
      const declaredBytes = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_REMOTE_LOGO_BYTES) {
        await response.body?.cancel?.().catch(() => undefined);
        throw new Error(
          `Remote class logo Content-Length (${declaredBytes} bytes) exceeds 4 MB limit`,
        );
      }
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_REMOTE_LOGO_BYTES) {
      throw new Error('Downloaded class logo buffer is empty or exceeds 4 MB');
    }
    await replaceClassLogo(manager, deps.db, job.guildId, classCode, buffer, deps.logger);
    return;
  }

  await syncDefaultApplicationEmojis(
    manager,
    deps.db,
    job.guildId,
    deps.iconsDir ?? DEFAULT_ICONS_DIR,
    deps.logger,
  );
}

async function executeWebSyncJob(deps: WebSyncProcessorDeps, job: WebSyncJobRow): Promise<void> {
  const eventId = resolveJobEventId(job);

  switch (job.action) {
    case 'REFRESH_EVENT_EMBED': {
      if (!eventId) {
        throw new Error('REFRESH_EVENT_EMBED job requires eventId');
      }
      const refresh = deps.refreshEventMessage ?? refreshEventMessage;
      await refresh(deps.client, deps.db, eventId);
      deps.sheetsSync?.schedule(job.guildId, eventId);
      return;
    }
    case 'SYNC_GOOGLE_SHEET': {
      deps.sheetsSync?.schedule(job.guildId, eventId ?? undefined);
      return;
    }
    case 'SYNC_CLASS_EMOJI': {
      await runClassEmojiSyncJob(deps, job);
      return;
    }
    default: {
      throw new Error(`Unsupported web_sync_jobs action: ${job.action}`);
    }
  }
}

/**
 * Fetch up to `batchLimit` (default 20) PENDING `web_sync_jobs` ordered by `created_at ASC`
 * and process each job independently, marking each `DONE` or `FAILED` without aborting the batch.
 */
export async function processPendingWebSyncJobs(
  deps: WebSyncProcessorDeps,
): Promise<{ processed: number; failed: number }> {
  const limit = Math.max(1, deps.batchLimit ?? DEFAULT_BATCH_LIMIT);
  const nowFn = deps.now ?? (() => new Date());

  const pendingQuery = deps.db
    .select()
    .from(webSyncJobs)
    .where(eq(webSyncJobs.status, 'PENDING'));
  const orderedQuery =
    typeof (pendingQuery as { orderBy?: unknown }).orderBy === 'function'
      ? pendingQuery.orderBy(asc(webSyncJobs.createdAt))
      : pendingQuery;
  const jobs: WebSyncJobRow[] =
    typeof (orderedQuery as { limit?: unknown }).limit === 'function'
      ? await orderedQuery.limit(limit)
      : (await orderedQuery).slice(0, limit);

  let processed = 0;
  let failed = 0;

  for (const job of jobs) {
    try {
      await executeWebSyncJob(deps, job);
      await deps.db
        .update(webSyncJobs)
        .set({
          status: 'DONE',
          errorMessage: null,
          processedAt: nowFn(),
        })
        .where(eq(webSyncJobs.id, job.id));
      processed += 1;
    } catch (err) {
      const errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
      failed += 1;
      deps.logger.warn(
        {
          jobId: job.id,
          guildId: job.guildId,
          eventId: job.eventId,
          action: job.action,
          err: errorMessage,
        },
        'Failed to process web_sync_jobs entry',
      );
      try {
        await deps.db
          .update(webSyncJobs)
          .set({
            status: 'FAILED',
            errorMessage,
            processedAt: nowFn(),
          })
          .where(eq(webSyncJobs.id, job.id));
      } catch (updateErr) {
        deps.logger.error(
          {
            jobId: job.id,
            err: updateErr instanceof Error ? updateErr.message : String(updateErr),
          },
          'Failed to persist FAILED status on web_sync_jobs entry',
        );
      }
    }
  }

  return { processed, failed };
}

/**
 * Start a 5-second polling loop over `web_sync_jobs` (Supavisor transaction-pooler safe,
 * avoiding PostgreSQL LISTEN/NOTIFY) guarded by an `isPolling` concurrency mutex.
 */
export function startWebSyncPoller(
  ctx: BotContext,
  client: Client,
  intervalMs: number = DEFAULT_POLL_INTERVAL_MS,
): { stop: () => void } {
  let isPolling = false;
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (stopped || isPolling) {
      return;
    }
    const maybeReadyClient = client as { isReady?: () => boolean };
    if (typeof maybeReadyClient.isReady === 'function' && !maybeReadyClient.isReady()) {
      return;
    }

    isPolling = true;
    try {
      await processPendingWebSyncJobs({
        db: ctx.db,
        client,
        logger: ctx.logger,
        sheetsSync: ctx.sheetsSync,
        iconsDir: ctx.iconsDir,
      });
    } catch (err) {
      ctx.logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        'Unhandled error in web_sync_jobs 5s poller tick',
      );
    } finally {
      isPolling = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
