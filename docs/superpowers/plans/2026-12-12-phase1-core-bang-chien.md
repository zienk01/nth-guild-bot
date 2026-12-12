# Phase 1: Core Bang Chiến, Logo Lưu Phái, Tích Điểm & Excel Online Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify the foundational TypeScript Monorepo and complete Phase 1 of the Nghịch Thủy Hàn Discord Bot — structured logging + localhost debug harness, PostgreSQL schema (12 tables), 10 custom class logos via Discord Application Emojis, 5-button Bang Chiến/Scrim attendance & 6-player squad balancing, multi-room Voice check-in, immutable dual-metric point ledger, debounced realtime Google Sheets sync + `.xlsx` export, Leader/Guild Master analytics, and recurring event reminders.

**Architecture:** `npm workspaces` TypeScript monorepo (`packages/shared`, `packages/db`, `apps/bot`) targeting Node 24 LTS and Supabase Free PostgreSQL (`postgres` driver with `{ prepare: false }`). Pure domain algorithms (RBAC, squad balancing, point ledger aggregation, embed pagination) live in `packages/shared` for 100% unit-testability and direct reuse in Phase 4 Web Dashboard; Discord handlers, Google Sheets debounced batch sync, and `web_sync_jobs` 5s polling run in `apps/bot`.

**Tech Stack:** Node.js 24 LTS, TypeScript 5 (strict), `discord.js@^14.28.1`, `drizzle-orm@^0.45.4`, `postgres@^4.3.0`, `zod@^4.6.7`, `pino@^10.4.0`, `sharp@^0.35.6`, `googleapis@^191.0.0`, `exceljs@^4.4.0`, `croner@^11.1.0`, `vitest`, `tsx@^4.23.15`.

**Spec:** `docs/superpowers/specs/2026-12-12-nth-discord-bot-design.md`

## Global Constraints

- Runtime baseline: Node.js 24 LTS (`npm workspaces`, no `pnpm`/`bun`/`docker` required locally on Windows).
- `discord.js@^14.28.1`: MUST use `flags: MessageFlags.Ephemeral` (never `ephemeral: true`) and `Events.ClientReady` (never raw `'ready'`).
- Discord 3-second rule: every DB/Sheets/API interaction calls `deferReply()` / `deferUpdate()` immediately; Modals are ALWAYS the first response (never `defer` before `showModal`).
- Slash commands are registered exclusively via standalone `apps/bot/src/deploy-commands.ts` (never synced on startup).
- Drizzle `postgres` client MUST set `{ prepare: false }` for Supabase Supavisor Transaction Pooler (port `6543`); `web_sync_jobs` MUST use 5-second polling (never PostgreSQL `LISTEN/NOTIFY`).
- Google Sheets API v4: Service Account auth; NEVER write 1 cell per click — debounce 4 seconds into a single `spreadsheets.values.batchUpdate` with exponential backoff + jitter on `429`/`503`.
- Structured logging (`pino`) MUST attach `correlationId`, `module`, `durationMs` and write to both console (`pino-pretty` in dev) and rotating NDJSON files in `logs/` plus an in-memory 100-entry ring buffer exposed only on `127.0.0.1:3099`.
- `npm run typecheck && npm test` MUST pass with 0 errors before committing every task.

## Review Focus

1. **60+ concurrent signups overflowing Discord Embed 1,024-char field / 6,000-char total limit:** `renderEventRosterEmbeds` must split long rosters cleanly across multiple fields/embeds instead of throwing `DiscordAPIError[50035]`, pinned in Task 3 & Task 6 tests.
2. **Duplicate Voice check-in awarding double points:** Re-running `/event checkin-voice` on the same event must be idempotent per `(event_id, discord_user_id, category)` and never credit points twice, pinned in Task 8 tests.
3. **Google Sheets burst under 60 simultaneous signups hitting HTTP `429`:** Rapid signup updates within 4 seconds must coalesce into one `batchUpdate`, and transient `429` responses must retry with exponential backoff without dropping the latest state, pinned in Task 9 tests.
4. **Concurrent open Scrim + Bang Chiến overwriting `Doi_Hinh_Chinh`:** Pinning/routing must keep `Doi_Hinh_Chinh` bound only to the pinned/nearest `BANG_CHIEN` event while writing each open event to its own `Tran_<DD-MM>_<shortId>` tab, pinned in Task 9 tests.
5. **Non-Officer invoking admin button or slash command via raw `customId`:** Component handlers must re-verify 3-tier role permissions on every click (never trusting `customId`), pinned in Task 5 & Task 8 tests.

---

## File Structure Map

- `package.json`, `tsconfig.base.json`, `vitest.config.ts` — Workspace scripts (`test`, `typecheck`, `build`, `dev:bot`, `db:push`, `db:seed`, `bot:deploy-commands`, `smoke:*`)
- `packages/shared/src/env.ts` — Zod v4 environment schema with clear Vietnamese/English diagnostics on missing keys
- `packages/shared/src/logger.ts` — `pino` structured logger factory + file stream + 100-entry ring buffer (`getRecentLogs`)
- `packages/shared/src/permissions.ts` — 3-tier RBAC (`GUILD_MASTER`, `OFFICER`, `MEMBER`)
- `packages/shared/src/team-balancer.ts` — Pure 6-player squad balancer (Healer/Tank priority + combat-power snake draft + >60 overflow to Reserve)
- `packages/shared/src/points.ts` — Pure dual-metric ledger calculation (`earnedPoints`, `spendablePoints`), Voice check-in diffing, season carry-over calculation
- `packages/shared/src/embed-paginator.ts` — Safe Discord field/embed chunker (<1,024 chars/field, <5,800 chars/embed)
- `packages/db/src/schema.ts` — 12 PostgreSQL tables (`guilds`, `gameClasses`, `memberProfiles`, `events`, `eventSignups`, `eventSquads`, `squadAssignments`, `guildPointLedger`, `ttsSettings`, `ttsDictionary`, `aiSettings`, `webSyncJobs`) with unique constraints & indexes
- `packages/db/src/client.ts` — Drizzle + `postgres({ prepare: false })` singleton factory
- `packages/db/src/seed.ts` — 10 default Nghịch Thủy Hàn sects (`DEFAULT_NTH_CLASSES`) & default guild/point-rules seeder
- `assets/class-icons/*.png` — 10 default sect icon images (256×256 PNG)
- `apps/bot/src/debug/runtime-state.ts`, `apps/bot/src/debug/health-server.ts` — In-memory subsystem health registry + `127.0.0.1:3099` debug HTTP server
- `apps/bot/src/client.ts`, `apps/bot/src/index.ts`, `apps/bot/src/deploy-commands.ts` — Discord client bootstrap, graceful shutdown, standalone command deployment
- `apps/bot/src/services/emoji-sync.service.ts` — `sharp` 128×128 normalizer + Discord Application Emojis upload/replace
- `apps/bot/src/services/roster.service.ts`, `apps/bot/src/interactions/event-signup.ts` — Event CRUD, 5-button signup state machine, roster embed rendering
- `apps/bot/src/services/team.service.ts`, `apps/bot/src/services/web-sync.service.ts` — Atomic squad initialization, auto-balance persistence, manual moves, 5s `web_sync_jobs` poller
- `apps/bot/src/services/points.service.ts` — Multi-room Voice check-in, No-Show confirmation flow, immutable ledger mutations, season rollover
- `apps/bot/src/services/sheets-sync.service.ts`, `apps/bot/src/services/excel-export.service.ts` — 4s debounced Google Sheets v4 batch sync + `exceljs` 4-sheet `.xlsx` generator
- `apps/bot/src/services/analytics.service.ts`, `apps/bot/src/services/scheduler.service.ts` — Leader reports, Guild Master `/overview`, `croner` UTC+7 reminders & weekly recurrence
- `apps/bot/src/commands/*.ts` — `/setup`, `/profile`, `/class`, `/event`, `/team`, `/points`, `/export`, `/stats`, `/overview`, `/debug`
- `apps/bot/src/scripts/smoke-db.ts`, `apps/bot/src/scripts/smoke-sheets.ts` — Live integration verification scripts
- `apps/bot/Dockerfile`, `docker-compose.yml` — Production container setup

---

### Task 1: Monorepo Bootstrap, Env Validation, Structured Logger & Local Debug HTTP Server

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `vitest.config.ts`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/env.ts`, `packages/shared/src/logger.ts`, `packages/shared/src/index.ts`
- Create: `apps/bot/package.json`, `apps/bot/tsconfig.json`, `apps/bot/src/debug/runtime-state.ts`, `apps/bot/src/debug/health-server.ts`
- Test: `packages/shared/tests/logger-env.test.ts`, `apps/bot/tests/health-server.test.ts`

**Interfaces:**
- Consumes: none (foundational task)
- Produces:
  - `loadEnv(source?: Record<string, string | undefined>): AppEnv`
  - `createLogger(moduleName: string, options?: { logDir?: string }): pino.Logger`
  - `getRecentLogs(filter?: { level?: string; limit?: number }): LogEntry[]`
  - `RuntimeDiagnostics` class (`setGatewayStatus`, `setDbStatus`, `setSheetsStatus`, `setVoiceStatus`, `setAiStatus`, `snapshot()`)
  - `startDebugServer(diagnostics: RuntimeDiagnostics, options: { host: string; port: number; dbPing?: () => Promise<number> }): Promise<{ url: string; close: () => Promise<void> }>`

- [ ] **Step 1: Write failing tests for env validation, ring-buffer logger, and localhost debug server**

```ts
// packages/shared/tests/logger-env.test.ts
import { describe, it, expect } from 'vitest';
import { loadEnv, createLogger, getRecentLogs, clearRecentLogs } from '../src/index.js';

describe('loadEnv & structured logger', () => {
  it('rejects missing DISCORD_TOKEN and accepts valid minimal env', () => {
    expect(() => loadEnv({})).toThrow(/DISCORD_TOKEN/);
    const env = loadEnv({
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: '123456',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/nth',
    });
    expect(env.DEBUG_HTTP_HOST).toBe('127.0.0.1');
    expect(env.DEBUG_HTTP_PORT).toBe(3099);
    expect(env.DEFAULT_TIMEZONE).toBe('Asia/Ho_Chi_Minh');
  });

  it('records structured logs with correlationId into ring buffer capped at 100', () => {
    clearRecentLogs();
    const log = createLogger('roster', { writeToFile: false });
    log.error({ correlationId: 'int-99', guildId: 'g-1' }, 'signup failed');
    const entries = getRecentLogs({ level: 'error', limit: 10 });
    expect(entries).toHaveLength(1);
    expect(entries[0].module).toBe('roster');
    expect(entries[0].correlationId).toBe('int-99');
  });
});
```

```ts
// apps/bot/tests/health-server.test.ts
import { describe, it, expect, afterEach } from 'vitest';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';
import { startDebugServer } from '../src/debug/health-server.js';

describe('Local Debug HTTP Server', () => {
  let closeServer: (() => Promise<void>) | undefined;
  afterEach(async () => { if (closeServer) await closeServer(); closeServer = undefined; });

  it('serves /health, /debug/status, and /debug/logs on 127.0.0.1 only', async () => {
    const diag = new RuntimeDiagnostics();
    diag.setGatewayStatus({ connected: true, pingMs: 42, guildCount: 1 });
    const srv = await startDebugServer(diag, { host: '127.0.0.1', port: 0, dbPing: async () => 5 });
    closeServer = srv.close;

    const health = await fetch(`${srv.url}/health`).then((r) => r.json());
    expect(health.status).toBe('ok');
    expect(health.dbLatencyMs).toBe(5);
    expect(health.gateway.pingMs).toBe(42);

    const status = await fetch(`${srv.url}/debug/status`).then((r) => r.json());
    expect(status.subsystems).toHaveProperty('sheets');
    expect(status.subsystems).toHaveProperty('voice');
  });
});
```

- [ ] **Step 2: Run workspace install & verify tests fail before implementation**

Run: `npm install && npm test -- packages/shared/tests/logger-env.test.ts apps/bot/tests/health-server.test.ts`
Expected: FAIL (`Cannot find module '../src/index.js'` / `'../src/debug/health-server.js'`)

- [ ] **Step 3: Implement workspace manifests, `env.ts`, `logger.ts`, `runtime-state.ts`, and `health-server.ts`**
  - Root `package.json`: `"workspaces": ["packages/*", "apps/*"]`, scripts: `test` (`vitest run`), `typecheck` (`tsc -b`), `build`, `dev:bot`, `db:push`, `db:seed`, `bot:deploy-commands`, `smoke:db`, `smoke:sheets`.
  - `packages/shared/src/env.ts`: `zod@^4.6.7` schema validating required vars (`DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DATABASE_URL`) and optional Sheets/TTS/AI keys with defaults (`DEBUG_HTTP_HOST='127.0.0.1'`, `DEBUG_HTTP_PORT=3099`, `DEFAULT_TIMEZONE='Asia/Ho_Chi_Minh'`, `LOG_LEVEL='debug'`).
  - `packages/shared/src/logger.ts`: `pino@^10.4.0` multistream writing to console + `logs/bot.ndjson` + `logs/error.ndjson` (level >= `error`) + 100-entry in-memory ring buffer; redact `DISCORD_TOKEN`, `GOOGLE_PRIVATE_KEY`, `GEMINI_API_KEY`, `DATABASE_URL`.
  - `apps/bot/src/debug/health-server.ts`: Node native `http.createServer` refusing non-loopback hosts by default, exposing `GET /health`, `GET /debug/status`, `GET /debug/logs?level=&limit=`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- packages/shared/tests/logger-env.test.ts apps/bot/tests/health-server.test.ts`
Expected: PASS (2 test files passed, 0 TS errors)

- [ ] **Step 5: Commit**

```bash
git add package.json tsconfig.base.json vitest.config.ts packages/shared apps/bot
git commit -m "feat(core): bootstrap monorepo, pino ring-buffer logger, and localhost debug server"
```

---

### Task 2: PostgreSQL 12-Table Schema (`packages/db`), Supabase Pooler Client, 10-Class Seed & `smoke:db`

**Files:**
- Create: `packages/db/package.json`, `packages/db/tsconfig.json`, `packages/db/drizzle.config.ts`
- Create: `packages/db/src/schema.ts`, `packages/db/src/client.ts`, `packages/db/src/seed.ts`, `packages/db/src/index.ts`
- Create: `apps/bot/src/scripts/smoke-db.ts`
- Test: `packages/db/tests/schema.test.ts`

**Interfaces:**
- Consumes: `loadEnv`, `createLogger` from `@nth/shared`
- Produces:
  - `createDb(databaseUrl: string): { db: AppDatabase; close: () => Promise<void>; ping: () => Promise<number> }`
  - Tables exported from `@nth/db`: `guilds`, `gameClasses`, `memberProfiles`, `events`, `eventSignups`, `eventSquads`, `squadAssignments`, `guildPointLedger`, `ttsSettings`, `ttsDictionary`, `aiSettings`, `webSyncJobs`
  - `DEFAULT_NTH_CLASSES: readonly DefaultClassSeed[]` (exact 10 sects from Spec Section 5)
  - `DEFAULT_POINT_RULES: PointRules` (`{ bangChien: 10, scrim: 5, bench: 5, excused: 0, noShow: -5 }`)
  - `seedGuildDefaults(db: AppDatabase, guildId: string, guildName: string): Promise<void>`

- [ ] **Step 1: Write failing tests for all 12 tables, unique constraints, Supabase pooler config, and 10-sect seed data**

```ts
// packages/db/tests/schema.test.ts
import { describe, it, expect } from 'vitest';
import { getTableName, getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from '../src/schema.js';
import { DEFAULT_NTH_CLASSES, DEFAULT_POINT_RULES } from '../src/seed.js';
import { buildPostgresOptions } from '../src/client.js';

describe('PostgreSQL schema & seed', () => {
  it('defines all 12 required tables with expected SQL names', () => {
    const names = [
      schema.guilds, schema.gameClasses, schema.memberProfiles, schema.events,
      schema.eventSignups, schema.eventSquads, schema.squadAssignments,
      schema.guildPointLedger, schema.ttsSettings, schema.ttsDictionary,
      schema.aiSettings, schema.webSyncJobs,
    ].map((t) => getTableName(t));
    expect(names).toEqual([
      'guilds', 'game_classes', 'member_profiles', 'events',
      'event_signups', 'event_squads', 'squad_assignments',
      'guild_point_ledger', 'tts_settings', 'tts_dictionary',
      'ai_settings', 'web_sync_jobs',
    ]);
  });

  it('enforces prepare: false for Supabase Supavisor compatibility', () => {
    expect(buildPostgresOptions('postgresql://x:y@pooler.supabase.com:6543/postgres').prepare).toBe(false);
  });

  it('enforces unique constraints on squad_assignments and event_signups', () => {
    const signupUniques = getTableConfig(schema.eventSignups).uniqueConstraints.map((u) => u.columns.map((c) => c.name));
    expect(signupUniques).toContainEqual(['event_id', 'discord_user_id']);
    const assignUniques = getTableConfig(schema.squadAssignments).uniqueConstraints.map((u) => u.columns.map((c) => c.name));
    expect(assignUniques).toContainEqual(['event_id', 'discord_user_id']);
    expect(assignUniques).toContainEqual(['squad_id', 'slot_index']);
  });

  it('seeds exactly 10 Nghịch Thủy Hàn sects and default point rules', () => {
    expect(DEFAULT_NTH_CLASSES).toHaveLength(10);
    expect(DEFAULT_NTH_CLASSES.map((c) => c.code)).toEqual([
      'thiet_y', 'huyet_ha', 'than_tuong', 'cuu_linh', 'toai_mong',
      'to_van', 'long_ngam', 'huyen_co', 'thuong_lan', 'trieu_quang',
    ]);
    expect(DEFAULT_POINT_RULES).toEqual({ bangChien: 10, scrim: 5, bench: 5, excused: 0, noShow: -5 });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- packages/db/tests/schema.test.ts`
Expected: FAIL (`Cannot find module '../src/schema.js'`)

- [ ] **Step 3: Implement `schema.ts`, `client.ts`, `seed.ts`, `drizzle.config.ts`, and `smoke-db.ts`**
  - Define exact columns, FKs (`onDelete: 'cascade'` where appropriate), unique constraints, and indexes from Spec Section 6 (`events(status, start_at)`, `guild_point_ledger(guild_id, season_key, discord_user_id)`, `guild_point_ledger(event_id, discord_user_id, category)`).
  - `buildPostgresOptions(url)` always sets `{ prepare: false, max: 10, idle_timeout: 20 }`.
  - `seedGuildDefaults` upserts `guilds` (`active_season_key = YYYY-MM`, `point_rules = DEFAULT_POINT_RULES`), inserts missing `game_classes` (`onConflictDoNothing`), default `tts_settings` (`vi-VN-HoaiMyNeural`), and default `ai_settings`.
  - `apps/bot/src/scripts/smoke-db.ts`: runs `ping()`, verifies all 12 tables exist in `information_schema.tables`, and exits 0 with latency log.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- packages/db/tests/schema.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/db apps/bot/src/scripts/smoke-db.ts
git commit -m "feat(db): add 12-table Drizzle PostgreSQL schema, 10 NTH class seed, and smoke:db"
```

---

### Task 3: Pure Domain Logic (`packages/shared`) — RBAC, Squad Auto-Balancer, Dual-Metric Points & Embed Paginator

**Files:**
- Create: `packages/shared/src/permissions.ts`
- Create: `packages/shared/src/team-balancer.ts`
- Create: `packages/shared/src/points.ts`
- Create: `packages/shared/src/embed-paginator.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/tests/domain.test.ts`

**Interfaces:**
- Consumes: `PointRules` types
- Produces:
  - `resolveMemberTier(input: { roleIds: string[]; isAdmin: boolean; hasManageGuild: boolean; guildMasterRoleId?: string | null; officerRoleId?: string | null }): 'GUILD_MASTER' | 'OFFICER' | 'MEMBER'`
  - `balanceSquads(signups: BalanceCandidate[], config: { maxPlayers: number; partySize: number; squadCount: number }): BalancedRosterResult`
  - `computeSeasonBalances(entries: LedgerRow[], seasonKey: string): Map<string, { earnedPoints: number; spendablePoints: number; bcCount: number; scrimCount: number; noShowCount: number }>`
  - `computeVoiceCheckinDiff(signups: SignupCheckinInput[], voiceUserIds: Set<string>, alreadyAwardedUserIds: Set<string>, eventType: string, rules: PointRules): CheckinDiffResult`
  - `chunkEmbedLines(lines: string[], maxFieldChars?: number): string[]`

- [ ] **Step 1: Write failing tests covering RBAC, 60v60 overflow balancing, dual-metric points, idempotent checkin diff, and 60-player Embed pagination**

```ts
// packages/shared/tests/domain.test.ts
import { describe, it, expect } from 'vitest';
import { resolveMemberTier, balanceSquads, computeSeasonBalances, computeVoiceCheckinDiff, chunkEmbedLines } from '../src/index.js';

describe('Domain logic', () => {
  it('resolves 3-tier RBAC correctly', () => {
    expect(resolveMemberTier({ roleIds: ['gm'], isAdmin: false, hasManageGuild: false, guildMasterRoleId: 'gm', officerRoleId: 'off' })).toBe('GUILD_MASTER');
    expect(resolveMemberTier({ roleIds: ['off'], isAdmin: false, hasManageGuild: false, guildMasterRoleId: 'gm', officerRoleId: 'off' })).toBe('OFFICER');
    expect(resolveMemberTier({ roleIds: ['mem'], isAdmin: false, hasManageGuild: false, guildMasterRoleId: 'gm', officerRoleId: 'off' })).toBe('MEMBER');
  });

  it('balances 65 signups into 10 squads of 6 with healer/tank spread and 5 reserves', () => {
    const signups = [
      ...Array.from({ length: 10 }, (_, i) => ({ userId: `h${i}`, roleGroup: 'HEALER' as const, combatPower: 100000 - i * 100, signedAt: new Date(i) })),
      ...Array.from({ length: 10 }, (_, i) => ({ userId: `t${i}`, roleGroup: 'TANK' as const, combatPower: 95000 - i * 100, signedAt: new Date(10 + i) })),
      ...Array.from({ length: 45 }, (_, i) => ({ userId: `d${i}`, roleGroup: 'RANGED_DPS' as const, combatPower: 120000 - i * 500, signedAt: new Date(20 + i) })),
    ];
    const res = balanceSquads(signups, { maxPlayers: 60, partySize: 6, squadCount: 10 });
    expect(res.squads).toHaveLength(10);
    for (const sq of res.squads) {
      expect(sq.members).toHaveLength(6);
      expect(sq.members.some((m) => m.roleGroup === 'HEALER')).toBe(true);
      expect(sq.members.some((m) => m.roleGroup === 'TANK')).toBe(true);
    }
    expect(res.reserves).toHaveLength(5);
    expect(res.reserves.every((r) => r.combatPower <= 100000)).toBe(true);
  });

  it('separates earnedPoints from spendablePoints on REDEEM and CARRY_OVER', () => {
    const map = computeSeasonBalances([
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: 20, category: 'CARRY_OVER' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: 10, category: 'BANG_CHIEN' },
      { discordUserId: 'u1', seasonKey: '2026-12', deltaPoints: -15, category: 'REDEEM' },
    ], '2026-12');
    expect(map.get('u1')?.earnedPoints).toBe(10);
    expect(map.get('u1')?.spendablePoints).toBe(15);
  });

  it('skips already-awarded users during voice check-in diff (idempotency)', () => {
    const diff = computeVoiceCheckinDiff(
      [{ userId: 'u1', status: 'CONFIRMED' }, { userId: 'u2', status: 'CONFIRMED' }, { userId: 'u3', status: 'BENCH' }],
      new Set(['u1', 'u3', 'u4']),
      new Set(['u1']),
      'BANG_CHIEN_60',
      { bangChien: 10, scrim: 5, bench: 5, excused: 0, noShow: -5 },
    );
    expect(diff.toAward.map((a) => [a.userId, a.points])).toEqual([['u3', 5], ['u4', 10]]);
    expect(diff.pendingNoShows).toEqual(['u2']);
  });

  it('chunks 60 roster lines safely below Discord 1024-char field limit', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `<:thiet_y:123456789012345678> **Player_${i}** — 150,000 CL`);
    const chunks = chunkEmbedLines(lines, 1000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 1000)).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- packages/shared/tests/domain.test.ts`
Expected: FAIL (`resolveMemberTier is not a function`)

- [ ] **Step 3: Implement `permissions.ts`, `team-balancer.ts`, `points.ts`, and `embed-paginator.ts`**
  - `balanceSquads`: select top `maxPlayers` candidates by ensuring up to `squadCount` `HEALER`s and `squadCount` `TANK`/`MELEE_DPS` frontline first, filling remaining active slots by `combatPower DESC, signedAt ASC`; place overflow into `reserves`; distribute active `HEALER` -> `TANK` -> `MELEE_DPS` -> remaining roles via snake draft across squads `1..squadCount` (sorted by current lowest squad power) and assign `slotIndex: 1..partySize`.
  - `chunkEmbedLines`: split cleanly on newline boundaries, truncating any pathological single line > `maxFieldChars`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- packages/shared/tests/domain.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src packages/shared/tests/domain.test.ts
git commit -m "feat(shared): implement RBAC, 60v60 squad auto-balancer, dual-metric points, and embed paginator"
```

---

### Task 4: 10 Default Nghịch Thủy Hàn Class Icons + `sharp` Resizer + Discord Application Emojis Sync

**Files:**
- Create: `assets/class-icons/{thiet_y,huyet_ha,than_tuong,cuu_linh,toai_mong,to_van,long_ngam,huyen_co,thuong_lan,trieu_quang}.png`
- Create: `apps/bot/src/services/emoji-sync.service.ts`
- Test: `apps/bot/tests/emoji-sync.service.test.ts`

**Interfaces:**
- Consumes: `gameClasses` from `@nth/db`, `createLogger` from `@nth/shared`
- Produces:
  - `normalizeLogoImage(input: Buffer): Promise<Buffer>` (outputs `128×128` PNG < 256 KB via `sharp@^0.35.6`)
  - `syncDefaultApplicationEmojis(appEmojis: AppEmojiManager, db: AppDatabase, guildId: string, iconsDir: string): Promise<{ created: number; reused: number }>`
  - `replaceClassLogo(appEmojis: AppEmojiManager, db: AppDatabase, guildId: string, classCode: string, imageBuffer: Buffer): Promise<{ appEmojiId: string; emojiMarkup: string; logoUrl: string }>`

- [ ] **Step 1: Generate 10 cohesive Nghịch Thủy Hàn sect emblem icons into `assets/class-icons/*.png`**
  - Use `image-generator` (Nano Banana) to generate clean high-contrast circular martial-arts guild emblem PNGs for all 10 sects (`thiet_y`, `huyet_ha`, `than_tuong`, `cuu_linh`, `toai_mong`, `to_van`, `long_ngam`, `huyen_co`, `thuong_lan`, `trieu_quang`) and normalize them to 256×256 PNGs.

- [ ] **Step 2: Write failing tests for `normalizeLogoImage`, idempotent default sync, and custom logo replacement**

```ts
// apps/bot/tests/emoji-sync.service.test.ts
import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import { normalizeLogoImage, syncDefaultApplicationEmojis } from '../src/services/emoji-sync.service.js';

describe('Class Logo & Application Emojis Sync', () => {
  it('resizes arbitrary PNG/WebP upload to 128x128 PNG under 256KB', async () => {
    const bigPng = await sharp({ create: { width: 512, height: 512, channels: 4, background: { r: 200, g: 50, b: 50, alpha: 1 } } }).png().toBuffer();
    const out = await normalizeLogoImage(bigPng);
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(128);
    expect(meta.height).toBe(128);
    expect(out.byteLength).toBeLessThan(256 * 1024);
  });

  it('reuses existing application emoji by name nth_<code_> instead of creating duplicates', async () => {
    const create = vi.fn().mockResolvedValue({ id: '999', name: 'nth_to_van', imageURL: () => 'https://cdn/999.png' });
    const fetch = vi.fn().mockResolvedValue(new Map([['111', { id: '111', name: 'nth_thiet_y', imageURL: () => 'https://cdn/111.png' }]]));
    // Pass mocked DB returning 2 classes: thiet_y and to_van
    const res = await syncDefaultApplicationEmojis({ fetch, create, delete: vi.fn() } as any, mockDbForTwoClasses(), 'g1', 'assets/class-icons');
    expect(res).toEqual({ created: 1, reused: 1 });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/emoji-sync.service.test.ts`
Expected: FAIL (`Cannot find module '../src/services/emoji-sync.service.js'`)

- [ ] **Step 4: Implement `apps/bot/src/services/emoji-sync.service.ts`**
  - Emoji naming convention: `nth_${classCode}` (alphanumeric + underscore, 2–32 chars).
  - `replaceClassLogo`: normalize buffer via `sharp` (`128×128`, `fit: 'contain'`, transparent background, PNG compressionLevel 9), delete old guild-specific custom emoji if distinct from shared default, create new via `appEmojis.create`, update `gameClasses.{appEmojiId, emojiMarkup, logoUrl}`.

- [ ] **Step 5: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- apps/bot/tests/emoji-sync.service.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add assets/class-icons apps/bot/src/services/emoji-sync.service.ts apps/bot/tests/emoji-sync.service.test.ts
git commit -m "feat(bot): add 10 NTH class icons and Discord Application Emojis sync service"
```

---

### Task 5: Discord Bot Shell, Standalone `deploy-commands.ts`, RBAC Middleware, `/setup`, `/profile`, `/class`, `/debug`

**Files:**
- Create: `apps/bot/src/types.ts`, `apps/bot/src/client.ts`, `apps/bot/src/index.ts`, `apps/bot/src/deploy-commands.ts`
- Create: `apps/bot/src/events/clientReady.ts`, `apps/bot/src/events/interactionCreate.ts`
- Create: `apps/bot/src/commands/setup.ts`, `apps/bot/src/commands/profile.ts`, `apps/bot/src/commands/class.ts`, `apps/bot/src/commands/debug.ts`, `apps/bot/src/commands/index.ts`
- Test: `apps/bot/tests/command-router.test.ts`

**Interfaces:**
- Consumes: `loadEnv`, `createLogger`, `resolveMemberTier`, `createDb`, `seedGuildDefaults`, `RuntimeDiagnostics`, `startDebugServer`, `syncDefaultApplicationEmojis`, `replaceClassLogo`
- Produces:
  - `BotContext` (`env`, `db`, `logger`, `diagnostics`, `commands`, `buttonHandlers`, `selectHandlers`, `modalHandlers`)
  - `SlashCommandModule` interface (`data`, `minTier`, `execute(interaction, ctx)`)
  - `routeInteraction(interaction, ctx): Promise<void>`

- [ ] **Step 1: Write failing tests verifying `MessageFlags.Ephemeral` RBAC rejection, error boundary without crashing process, and `correlationId` logging**

```ts
// apps/bot/tests/command-router.test.ts
import { describe, it, expect, vi } from 'vitest';
import { MessageFlags } from 'discord.js';
import { routeInteraction } from '../src/events/interactionCreate.js';

describe('Interaction Router & RBAC Guard', () => {
  it('blocks MEMBER from OFFICER command using MessageFlags.Ephemeral', async () => {
    const reply = vi.fn();
    const fakeInteraction = {
      id: 'int-1', guildId: 'g1', user: { id: 'u1' },
      isChatInputCommand: () => true, isButton: () => false, isStringSelectMenu: () => false, isModalSubmit: () => false,
      commandName: 'setup', member: { roles: { cache: new Map() }, permissions: { has: () => false } },
      replied: false, deferred: false, reply,
    };
    await routeInteraction(fakeInteraction as any, makeTestContext({ guildMasterRoleId: 'gm', officerRoleId: 'off' }));
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/command-router.test.ts`
Expected: FAIL (`Cannot find module '../src/events/interactionCreate.js'`)

- [ ] **Step 3: Implement bot shell, `deploy-commands.ts`, `/setup`, `/profile`, `/class`, `/debug health`**
  - Intents in `client.ts`: `Guilds`, `GuildMembers`, `GuildMessages`, `MessageContent`, `GuildVoiceStates` (exact minimal set required across Phases 1–3).
  - `client.once(Events.ClientReady, ...)` updates `diagnostics.setGatewayStatus` and starts debug server.
  - `SIGTERM`/`SIGINT` graceful shutdown closes debug server, destroys Discord client, closes DB pool.
  - `/setup`: configures roles (`guild_master_role`, `officer_role`, `member_role`), channels, Google Sheet URL, runs `seedGuildDefaults` + `syncDefaultApplicationEmojis`.
  - `/profile`: Modal/Select flow to save `ign`, `primary_class_id`, `secondary_class_id`, `combat_power`.
  - `/class list | add | set-logo | toggle`: validates attachment MIME (`image/png`, `image/webp`, `image/jpeg`, <= 4 MB), calls `replaceClassLogo`.
  - `/debug health` (`GUILD_MASTER` only): prints Ephemeral status summary from `diagnostics.snapshot()`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- apps/bot/tests/command-router.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/bot/src apps/bot/tests/command-router.test.ts
git commit -m "feat(bot): add discord.js v14.28 shell, RBAC router, /setup, /profile, /class, and /debug"
```

---

### Task 6: Bang Chiến / Scrim Event Creation, 5-Button Signup State Machine & Paginated Roster Embeds

**Files:**
- Create: `apps/bot/src/services/roster.service.ts`
- Create: `apps/bot/src/interactions/event-signup.ts`
- Create: `apps/bot/src/commands/event.ts`
- Modify: `apps/bot/src/commands/index.ts`, `apps/bot/src/events/interactionCreate.ts`
- Test: `apps/bot/tests/roster.service.test.ts`

**Interfaces:**
- Consumes: `events`, `eventSignups`, `gameClasses`, `memberProfiles` from `@nth/db`; `chunkEmbedLines` from `@nth/shared`
- Produces:
  - `createGuildEvent(db, input): Promise<EventRecord>`
  - `upsertEventSignup(db, input: { eventId: string; userId: string; classId: string; status: SignupStatus; note?: string }): Promise<SignupRecord>`
  - `renderEventRosterEmbeds(snapshot: EventRosterSnapshot): EmbedBuilder[]`
  - `buildSignupActionRow(eventId: string, locked: boolean): ActionRowBuilder<ButtonBuilder>`

- [ ] **Step 1: Write failing tests for 5-button row structure, Vietnam `DD/MM HH:mm` date parsing, and 60-player Embed rendering without exceeding Discord limits**

```ts
// apps/bot/tests/roster.service.test.ts
import { describe, it, expect } from 'vitest';
import { buildSignupActionRow, parseVietnamDateTime, renderEventRosterEmbeds } from '../src/services/roster.service.js';

describe('Roster Service & Signup UI', () => {
  it('builds exactly 5 buttons in 1 ActionRow (Tham gia, Đổi phái, Dự bị, Vào trễ, Xin vắng)', () => {
    const row = buildSignupActionRow('evt-1', false);
    expect(row.components).toHaveLength(5);
    expect(row.components.map((c) => (c.toJSON() as any).custom_id)).toEqual([
      'evt:join:evt-1', 'evt:class:evt-1', 'evt:bench:evt-1', 'evt:late:evt-1', 'evt:absent:evt-1',
    ]);
  });

  it('parses Vietnam UTC+7 datetime string DD/MM HH:mm accurately', () => {
    const dt = parseVietnamDateTime('20/12 20:00', 2026);
    expect(dt.toISOString()).toBe('2026-12-20T13:00:00.000Z');
  });

  it('renders 65 signups with class emojis into valid Embeds under 6000 chars each', () => {
    const embeds = renderEventRosterEmbeds(make65SignupSnapshot());
    expect(embeds.length).toBeGreaterThanOrEqual(1);
    for (const e of embeds) {
      expect(JSON.stringify(e.toJSON()).length).toBeLessThan(6000);
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/roster.service.test.ts`
Expected: FAIL (`Cannot find module '../src/services/roster.service.js'`)

- [ ] **Step 3: Implement `roster.service.ts`, `event-signup.ts`, and `/event` (`create`, `list`, `lock`, `result`, `pin-sheet`, `remind`)**
  - `evt:join:<id>`: if user has `memberProfiles.primaryClassId`, immediately upsert `CONFIRMED` and refresh Embed; otherwise reply Ephemeral with `StringSelectMenu` of active guild classes (with custom class logos!) so they register in 1 click.
  - `evt:absent:<id>`: calls `interaction.showModal()` IMMEDIATELY as first response (no `defer` before `showModal`!) to capture optional absence reason.
  - Supports multi-voice config (`voice_channel_id` and/or `voice_category_id`) and optional native `guild.scheduledEvents.create()`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- apps/bot/tests/roster.service.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/bot/src/services/roster.service.ts apps/bot/src/interactions/event-signup.ts apps/bot/src/commands/event.ts apps/bot/src/commands/index.ts apps/bot/src/events/interactionCreate.ts apps/bot/tests/roster.service.test.ts
git commit -m "feat(bot): implement /event lifecycle, 5-button signup flow, and paginated roster embeds"
```

---

### Task 7: Squad Management (`/team init | auto-balance | move | publish`) & `web_sync_jobs` 5s Poller

**Files:**
- Create: `apps/bot/src/services/team.service.ts`
- Create: `apps/bot/src/services/web-sync.service.ts`
- Create: `apps/bot/src/commands/team.ts`
- Modify: `apps/bot/src/commands/index.ts`, `apps/bot/src/index.ts`
- Test: `apps/bot/tests/team-websync.test.ts`

**Interfaces:**
- Consumes: `balanceSquads` from `@nth/shared`, `eventSquads`, `squadAssignments`, `webSyncJobs` from `@nth/db`, `refreshEventMessage` from `roster.service`
- Produces:
  - `initEventSquads(db, eventId, squadCount?, partySize?): Promise<SquadRecord[]>`
  - `autoBalanceAndSaveSquads(db, eventId, officerId): Promise<BalancedRosterResult>`
  - `moveMemberToSquad(db, input: { eventId: string; userId: string; targetSquadIndex: number; isLeader?: boolean; officerId: string }): Promise<void>`
  - `startWebSyncPoller(ctx: BotContext, intervalMs?: number): { stop: () => void }`

- [ ] **Step 1: Write failing tests for transactional squad persistence, slot-collision handling on manual move, and `web_sync_jobs` polling execution**

```ts
// apps/bot/tests/team-websync.test.ts
import { describe, it, expect, vi } from 'vitest';
import { processPendingWebSyncJobs } from '../src/services/web-sync.service.js';

describe('Web Sync Outbox Poller', () => {
  it('dispatches REFRESH_EVENT_EMBED jobs and marks them DONE without throwing on single job failure', async () => {
    const markDone = vi.fn();
    const markFailed = vi.fn();
    const refreshEvent = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Unknown Message'));

    await processPendingWebSyncJobs({
      fetchPending: async () => [
        { id: 'j1', guildId: 'g1', eventId: 'e1', action: 'REFRESH_EVENT_EMBED', payload: {} },
        { id: 'j2', guildId: 'g1', eventId: 'e2', action: 'REFRESH_EVENT_EMBED', payload: {} },
      ],
      markDone,
      markFailed,
      handlers: { REFRESH_EVENT_EMBED: refreshEvent },
      logger: makeSilentLogger(),
    });

    expect(markDone).toHaveBeenCalledWith('j1');
    expect(markFailed).toHaveBeenCalledWith('j2', expect.stringMatching(/Unknown Message/));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/team-websync.test.ts`
Expected: FAIL (`Cannot find module '../src/services/web-sync.service.js'`)

- [ ] **Step 3: Implement `team.service.ts`, `web-sync.service.ts`, and `/team` command (`OFFICER` minTier)**
  - `autoBalanceAndSaveSquads` runs inside a single Drizzle `db.transaction`: deletes old `squad_assignments` for `eventId`, writes balanced assignments, returns squads + reserves.
  - `moveMemberToSquad` runs inside `db.transaction`: removes user's old assignment in `eventId`, finds first open `slot_index` (`1..max_slots`) in `targetSquadIndex` (errors cleanly if target squad is full), inserts assignment.
  - `startWebSyncPoller` runs every `5000ms` (guarded by `isPolling` mutex so slow jobs never overlap).

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- apps/bot/tests/team-websync.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/bot/src/services/team.service.ts apps/bot/src/services/web-sync.service.ts apps/bot/src/commands/team.ts apps/bot/src/commands/index.ts apps/bot/src/index.ts apps/bot/tests/team-websync.test.ts
git commit -m "feat(bot): add /team auto-balance, manual squad moves, and 5s web_sync_jobs poller"
```

---

### Task 8: Multi-Room Voice Check-in, Immutable Point Ledger (`/points`) & Season Rollover

**Files:**
- Create: `apps/bot/src/services/points.service.ts`
- Create: `apps/bot/src/commands/points.ts`
- Modify: `apps/bot/src/commands/event.ts` (add `checkin-voice` subcommand + No-Show confirm button), `apps/bot/src/commands/index.ts`, `apps/bot/src/events/interactionCreate.ts`
- Test: `apps/bot/tests/points.service.test.ts`

**Interfaces:**
- Consumes: `computeVoiceCheckinDiff`, `computeSeasonBalances` from `@nth/shared`, `guildPointLedger`, `eventSignups`, `guilds` from `@nth/db`
- Produces:
  - `collectEventVoiceMembers(guild, event, fallbackChannelId?): Set<string>` (scans `voice_channel_ids` AND all voice channels inside `voice_category_id`, excluding bots)
  - `executeVoiceCheckin(db, input): Promise<{ awardedCount: number; pendingNoShows: string[]; skippedDuplicates: number }>`
  - `applyNoShowPenalties(db, input: { guildId: string; eventId: string; userIds: string[]; officerId: string }): Promise<number>`
  - `adjustMemberPoints(db, input): Promise<LedgerEntry>`
  - `rolloverSeason(db, input: { guildId: string; newSeasonKey: string; resetBalance: boolean; guildMasterId: string }): Promise<{ carriedUsers: number }>`

- [ ] **Step 1: Write failing tests for multi-channel Voice category scan, duplicate check-in protection, No-Show confirmation RBAC, and season carry-over**

```ts
// apps/bot/tests/points.service.test.ts
import { describe, it, expect } from 'vitest';
import { ChannelType } from 'discord.js';
import { collectEventVoiceMembers } from '../src/services/points.service.js';

describe('Voice Check-in & Point Ledger', () => {
  it('collects non-bot members across all voice channels inside event voice_category_id', () => {
    const fakeGuild = {
      channels: {
        cache: new Map([
          ['vc1', { id: 'vc1', type: ChannelType.GuildVoice, parentId: 'cat-bc', members: new Map([['u1', { user: { bot: false } }], ['b1', { user: { bot: true } }]]) }],
          ['vc2', { id: 'vc2', type: ChannelType.GuildVoice, parentId: 'cat-bc', members: new Map([['u2', { user: { bot: false } }]]) }],
          ['vc3', { id: 'vc3', type: ChannelType.GuildVoice, parentId: 'cat-other', members: new Map([['u3', { user: { bot: false } }]]) }],
        ]),
      },
    };
    const members = collectEventVoiceMembers(fakeGuild as any, { voiceChannelIds: [], voiceCategoryId: 'cat-bc' });
    expect([...members].sort()).toEqual(['u1', 'u2']);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/points.service.test.ts`
Expected: FAIL (`Cannot find module '../src/services/points.service.js'`)

- [ ] **Step 3: Implement `points.service.ts`, `/points` (`adjust`, `history`, `leaderboard`, `rules`, `new-season`), and `/event checkin-voice`**
  - `checkin-voice` awards `PRESENT` members immediately (idempotent against existing `guild_point_ledger` rows for that `event_id` + `discord_user_id`), and replies with a confirmation button `evt:noshow-confirm:<eventId>` (re-verifying `OFFICER` tier on click!) before writing `-5` `NO_SHOW` entries.
  - `rolloverSeason` (`GUILD_MASTER` only) runs in a single transaction: updates `guilds.active_season_key`, and when `resetBalance === false`, writes `CARRY_OVER` ledger rows for every user with `spendablePoints > 0`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- apps/bot/tests/points.service.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/bot/src/services/points.service.ts apps/bot/src/commands/points.ts apps/bot/src/commands/event.ts apps/bot/src/commands/index.ts apps/bot/src/events/interactionCreate.ts apps/bot/tests/points.service.test.ts
git commit -m "feat(bot): add multi-room voice check-in, immutable point ledger, and season rollover"
```

---

### Task 9: Debounced Google Sheets Realtime Sync (4 Tabs), Offline `.xlsx` Export (`exceljs`) & `smoke:sheets`

**Files:**
- Create: `apps/bot/src/services/sheets-sync.service.ts`
- Create: `apps/bot/src/services/excel-export.service.ts`
- Create: `apps/bot/src/commands/export.ts`
- Create: `apps/bot/src/scripts/smoke-sheets.ts`
- Modify: `apps/bot/src/commands/index.ts`, `apps/bot/src/interactions/event-signup.ts`, `apps/bot/src/services/team.service.ts`, `apps/bot/src/services/points.service.ts`
- Test: `apps/bot/tests/sheets-excel.test.ts`

**Interfaces:**
- Consumes: `googleapis@^191.0.0`, `exceljs@^4.4.0`, `RuntimeDiagnostics`
- Produces:
  - `SheetsSyncManager` class (`schedule(guildId: string, eventId?: string): void`, `flushNow(guildId: string): Promise<void>`)
  - `callWithBackoff<T>(fn: () => Promise<T>, options?: { retries?: number; baseMs?: number }): Promise<T>`
  - `resolveMainSheetEvent(openEvents: EventSummary[]): EventSummary | null`
  - `buildGuildWorkbookBuffer(snapshot: GuildExportSnapshot): Promise<Buffer>`

- [ ] **Step 1: Write failing tests for 4s debounce coalescing (60 clicks -> 1 batchUpdate), 429 exponential backoff, pinned `Doi_Hinh_Chinh` routing vs per-event tabs, and 4-sheet `.xlsx` generation**

```ts
// apps/bot/tests/sheets-excel.test.ts
import { describe, it, expect, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { SheetsSyncManager, callWithBackoff, resolveMainSheetEvent } from '../src/services/sheets-sync.service.js';
import { buildGuildWorkbookBuffer } from '../src/services/excel-export.service.js';

describe('Google Sheets Debounced Sync & Excel Export', () => {
  it('coalesces 60 rapid schedule calls into exactly 1 batch sync after debounce window', async () => {
    vi.useFakeTimers();
    const syncFn = vi.fn().mockResolvedValue(undefined);
    const mgr = new SheetsSyncManager({ debounceMs: 4000, performSync: syncFn });
    for (let i = 0; i < 60; i++) mgr.schedule('g1', 'evt-bc');
    await vi.advanceTimersByTimeAsync(4100);
    expect(syncFn).toHaveBeenCalledTimes(1);
    expect(syncFn).toHaveBeenCalledWith('g1', new Set(['evt-bc']));
    vi.useRealTimers();
  });

  it('retries HTTP 429 with backoff and succeeds', async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce({ code: 429 })
      .mockResolvedValueOnce('ok');
    const res = await callWithBackoff(fn, { retries: 3, baseMs: 1 });
    expect(res).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('keeps Doi_Hinh_Chinh bound to pinned or nearest BANG_CHIEN event, not Scrim', () => {
    const scrim = { id: 'e1', eventType: 'SCRIM', startAt: new Date('2026-12-16T13:00:00Z'), pinnedToMainSheet: false };
    const bc = { id: 'e2', eventType: 'BANG_CHIEN_60', startAt: new Date('2026-12-19T13:00:00Z'), pinnedToMainSheet: false };
    expect(resolveMainSheetEvent([scrim, bc])?.id).toBe('e2');
  });

  it('generates a valid 4-sheet .xlsx Buffer readable by ExcelJS', async () => {
    const buf = await buildGuildWorkbookBuffer(makeExportSnapshot());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Tong_Quan_Bang', 'Bang_Tich_Diem', 'Doi_Hinh_Chinh', 'Lich_Su_Giao_Dich',
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/sheets-excel.test.ts`
Expected: FAIL (`Cannot find module '../src/services/sheets-sync.service.js'`)

- [ ] **Step 3: Implement `sheets-sync.service.ts`, `excel-export.service.ts`, `/export excel | sync-sheet`, and `smoke-sheets.ts`**
  - `SheetsSyncManager` updates `diagnostics.setSheetsStatus({ pendingGuilds, lastSyncAt, lastError })` on every flush; auto-creates missing tabs (`Tong_Quan_Bang`, `Bang_Tich_Diem`, `Doi_Hinh_Chinh`, `Lich_Su_Giao_Dich`, and `Tran_<DD-MM>_<shortId>` capped at 10 active/recent event tabs) via `spreadsheets.batchUpdate`, then writes all cell ranges in a single `spreadsheets.values.batchUpdate`.
  - Wire `sheetsSync.schedule(guildId, eventId)` into signup updates, squad saves, and point ledger writes.
  - `apps/bot/src/scripts/smoke-sheets.ts`: authenticates Service Account from `.env`, verifies read/write access to `GOOGLE_TEST_SHEET_ID`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npm run typecheck && npm test -- apps/bot/tests/sheets-excel.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/bot/src/services/sheets-sync.service.ts apps/bot/src/services/excel-export.service.ts apps/bot/src/commands/export.ts apps/bot/src/scripts/smoke-sheets.ts apps/bot/src/commands/index.ts apps/bot/src/interactions/event-signup.ts apps/bot/src/services/team.service.ts apps/bot/src/services/points.service.ts apps/bot/tests/sheets-excel.test.ts
git commit -m "feat(bot): add debounced Google Sheets realtime sync, 4-sheet xlsx export, and smoke:sheets"
```

---

### Task 10: Analytics (`/stats`, `/overview`), UTC+7 Scheduler (`croner`) & Production Docker Config

**Files:**
- Create: `apps/bot/src/services/analytics.service.ts`
- Create: `apps/bot/src/services/scheduler.service.ts`
- Create: `apps/bot/src/commands/stats.ts`, `apps/bot/src/commands/overview.ts`
- Create: `apps/bot/Dockerfile`, `docker-compose.yml`
- Modify: `apps/bot/src/commands/index.ts`, `apps/bot/src/index.ts`, `README.md` (update Phase 1 progress tracker once verified!)
- Test: `apps/bot/tests/analytics-scheduler.test.ts`

**Interfaces:**
- Consumes: `events`, `eventSignups`, `guildPointLedger`, `gameClasses`, `memberProfiles` from `@nth/db`; `croner@^11.1.0`
- Produces:
  - `computeGuildHealthSummary(input): GuildHealthSummary` (active count, 4-week attendance rate, class distribution bars + shortage alerts, dormant members missing >= 3 consecutive completed Bang Chiến, win/loss ratio)
  - `startScheduler(ctx: BotContext): { stop: () => void }`

- [ ] **Step 1: Write failing tests for dormant-member detection (>= 3 consecutive misses), class shortage alerts, and reminder window selection**

```ts
// apps/bot/tests/analytics-scheduler.test.ts
import { describe, it, expect } from 'vitest';
import { computeGuildHealthSummary } from '../src/services/analytics.service.js';
import { findEventsDueForReminder } from '../src/services/scheduler.service.js';

describe('Guild Master Analytics & Scheduler', () => {
  it('flags members absent from 3 consecutive completed events and detects Healer shortage', () => {
    const summary = computeGuildHealthSummary({
      completedEvents: [
        { id: 'e1', matchResult: 'WIN', presentUserIds: new Set(['u1']) },
        { id: 'e2', matchResult: 'WIN', presentUserIds: new Set(['u1']) },
        { id: 'e3', matchResult: 'LOSS', presentUserIds: new Set(['u1']) },
      ],
      members: [
        { userId: 'u1', ign: 'A', roleGroup: 'TANK', className: 'Thiết Y' },
        { userId: 'u2', ign: 'B', roleGroup: 'RANGED_DPS', className: 'Thần Tương' },
      ],
    });
    expect(summary.dormantUserIds).toEqual(['u2']);
    expect(summary.winRatePct).toBeCloseTo(66.7, 0);
    expect(summary.shortageWarnings).toContain('HEALER');
  });

  it('selects OPEN events entering their remind_before_mins window only once', () => {
    const now = new Date('2026-12-19T12:10:00Z');
    const due = findEventsDueForReminder([
      { id: 'e1', status: 'OPEN', startAt: new Date('2026-12-19T13:00:00Z'), remindBeforeMins: 60, reminderSent: false },
      { id: 'e2', status: 'OPEN', startAt: new Date('2026-12-19T13:00:00Z'), remindBeforeMins: 60, reminderSent: true },
    ], now);
    expect(due.map((e) => e.id)).toEqual(['e1']);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- apps/bot/tests/analytics-scheduler.test.ts`
Expected: FAIL (`Cannot find module '../src/services/analytics.service.js'`)

- [ ] **Step 3: Implement `analytics.service.ts`, `scheduler.service.ts`, `/stats` (`me`, `leader`), `/overview` (`GUILD_MASTER`), `Dockerfile`, and `docker-compose.yml`**
  - `scheduler.service.ts`: uses `croner` running every minute in `Asia/Ho_Chi_Minh` to send event reminders and spawn next occurrence for events with `recurrence_cron`.
  - `apps/bot/Dockerfile`: `node:24-slim` + `apt-get install -y ffmpeg` + multi-stage TypeScript build + `HEALTHCHECK` against `http://127.0.0.1:3099/health`.

- [ ] **Step 4: Run full Phase 1 verification suite**

Run: `npm run typecheck && npm run build && npm test`
Expected: PASS (all Phase 1 unit & integration tests passing, clean build)

- [ ] **Step 5: Commit**

```bash
git add apps/bot/src/services/analytics.service.ts apps/bot/src/services/scheduler.service.ts apps/bot/src/commands/stats.ts apps/bot/src/commands/overview.ts apps/bot/src/commands/index.ts apps/bot/src/index.ts apps/bot/Dockerfile docker-compose.yml apps/bot/tests/analytics-scheduler.test.ts
git commit -m "feat(bot): complete Phase 1 with Leader/Guild Master analytics, UTC+7 scheduler, and Docker"
```
