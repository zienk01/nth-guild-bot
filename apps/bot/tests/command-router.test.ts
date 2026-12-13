import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import sharp from 'sharp';
import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  Routes,
} from 'discord.js';
import {
  aiSettings,
  gameClasses,
  guilds,
  memberProfiles,
  ttsSettings,
} from '@nth/db';
import {
  clearRecentLogs,
  createLogger,
  getRecentLogs,
  loadEnv,
  type AppEnv,
} from '@nth/shared';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';
import { createDiscordClient } from '../src/client.js';
import { deploySlashCommands } from '../src/deploy-commands.js';
import { registerClientReadyHandler } from '../src/events/clientReady.js';
import { routeInteraction } from '../src/events/interactionCreate.js';
import { extractGoogleSheetId } from '../src/commands/setup.js';
import { classCommand } from '../src/commands/class.js';
import { debugCommand } from '../src/commands/debug.js';
import { createCommands } from '../src/commands/index.js';
import type { BotContext, ComponentHandler, SlashCommandModule } from '../src/types.js';

function makeTestEnv(): AppEnv {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'debug',
    DISCORD_TOKEN: 'test-token',
    DISCORD_CLIENT_ID: '1234567890',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/nth',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'bong-ngoo@nth-project.iam.gserviceaccount.com',
    DEBUG_HTTP_HOST: '127.0.0.1',
    DEBUG_HTTP_PORT: '0',
  });
}

interface MockDbState {
  guildRows: Array<Record<string, unknown>>;
  classRows: Array<Record<string, unknown>>;
  profileRows: Array<Record<string, unknown>>;
}

function makeMockDb(initial: Partial<MockDbState> = {}) {
  const state: MockDbState = {
    guildRows: initial.guildRows ?? [
      {
        guildId: 'g1',
        name: 'Nghịch Thủy Hàn',
        timezone: 'Asia/Ho_Chi_Minh',
        activeSeasonKey: '2026-12',
        guildMasterRoleId: null,
        officerRoleId: null,
        memberRoleId: null,
        defaultEventChannelId: null,
        welcomeChannelId: null,
        googleSheetId: null,
        sheetSyncEnabled: false,
      },
    ],
    classRows: initial.classRows ?? [],
    profileRows: initial.profileRows ?? [],
  };

  function getRowsForTable(table: unknown): Array<Record<string, unknown>> {
    if (table === guilds) return state.guildRows;
    if (table === gameClasses) return state.classRows;
    if (table === memberProfiles) return state.profileRows;
    return [];
  }

  function buildColumnMap(table: unknown): Map<string, string> {
    const cols = getTableColumns(table as never);
    const map = new Map<string, string>();
    for (const [propKey, col] of Object.entries(cols)) {
      map.set((col as { name: string }).name, propKey);
    }
    return map;
  }

  function matchesWhereExpr(
    colMap: Map<string, string>,
    row: Record<string, unknown>,
    expr: unknown,
  ): boolean {
    if (!expr || typeof expr !== 'object' || !('queryChunks' in expr)) {
      return true;
    }
    const chunks = (expr as { queryChunks: unknown[] }).queryChunks;
    const isEqExpr = chunks.some(
      (c) =>
        c !== null &&
        typeof c === 'object' &&
        'value' in c &&
        Array.isArray((c as { value: unknown }).value) &&
        (c as { value: unknown[] }).value[0] === ' = ',
    );
    if (isEqExpr) {
      const colChunk = chunks.find(
        (c) => c !== null && typeof c === 'object' && 'name' in c && 'columnType' in c,
      ) as { name: string } | undefined;
      const paramChunk = chunks.find(
        (c) =>
          c !== null &&
          typeof c === 'object' &&
          'value' in c &&
          !Array.isArray((c as { value: unknown }).value),
      ) as { value: unknown } | undefined;
      if (!colChunk || !paramChunk) {
        return true;
      }
      const propKey = colMap.get(colChunk.name) ?? colChunk.name;
      return row[propKey] === paramChunk.value;
    }

    const nested = chunks.filter(
      (c) => c !== null && typeof c === 'object' && 'queryChunks' in c,
    );
    if (nested.length === 0) {
      return true;
    }
    const hasOr = chunks.some(
      (c) =>
        c !== null &&
        typeof c === 'object' &&
        'value' in c &&
        Array.isArray((c as { value: unknown }).value) &&
        (c as { value: unknown[] }).value[0] === ' or ',
    );
    return hasOr
      ? nested.some((sub) => matchesWhereExpr(colMap, row, sub))
      : nested.every((sub) => matchesWhereExpr(colMap, row, sub));
  }

  const db = {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => {
        const rows = getRowsForTable(table);
        const colMap = buildColumnMap(table);
        return {
          where: vi.fn((whereExpr?: unknown) => {
            const filtered = rows.filter((row) => matchesWhereExpr(colMap, row, whereExpr));
            const promise = Promise.resolve(filtered) as Promise<typeof filtered> & {
              limit: (n: number) => Promise<typeof filtered>;
              orderBy: () => Promise<typeof filtered>;
            };
            promise.limit = vi.fn(async (n: number) => filtered.slice(0, n));
            promise.orderBy = vi.fn(async () => filtered);
            return promise;
          }),
        };
      }),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((val: Record<string, unknown> | Array<Record<string, unknown>>) => {
        const items = Array.isArray(val) ? val : [val];
        const applyInsert = () => {
          if (table === guilds) {
            for (const item of items) {
              const idx = state.guildRows.findIndex((r) => r.guildId === item.guildId);
              if (idx >= 0) {
                state.guildRows[idx] = { ...state.guildRows[idx], ...item };
              } else {
                state.guildRows.push({ ...item });
              }
            }
          } else if (table === gameClasses) {
            for (const item of items) {
              if (!state.classRows.some((r) => r.guildId === item.guildId && r.code === item.code)) {
                state.classRows.push({ id: `uuid-${item.code}`, ...item });
              }
            }
          } else if (table === memberProfiles) {
            for (const item of items) {
              const idx = state.profileRows.findIndex(
                (r) => r.guildId === item.guildId && r.discordUserId === item.discordUserId,
              );
              if (idx >= 0) {
                state.profileRows[idx] = { ...state.profileRows[idx], ...item };
              } else {
                state.profileRows.push({ id: `prof-${item.discordUserId}`, ...item });
              }
            }
          } else if (table === ttsSettings || table === aiSettings) {
            // no-op for seed test
          }
        };

        const chain = Promise.resolve().then(() => {
          applyInsert();
          return undefined;
        }) as Promise<void> & {
          onConflictDoUpdate: () => Promise<void>;
          onConflictDoNothing: () => Promise<void>;
        };
        chain.onConflictDoUpdate = vi.fn(async () => {
          applyInsert();
        });
        chain.onConflictDoNothing = vi.fn(async () => {
          applyInsert();
        });
        return chain;
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((patch: Record<string, unknown>) => ({
        where: vi.fn((whereExpr?: unknown) => {
          const rows = getRowsForTable(table);
          const colMap = buildColumnMap(table);
          const updated: Array<Record<string, unknown>> = [];
          for (let i = 0; i < rows.length; i++) {
            if (matchesWhereExpr(colMap, rows[i], whereExpr)) {
              rows[i] = { ...rows[i], ...patch };
              updated.push(rows[i]);
            }
          }
          const promise = Promise.resolve(updated) as Promise<typeof updated> & {
            returning: () => Promise<typeof updated>;
          };
          promise.returning = vi.fn(async () => updated);
          return promise;
        }),
      })),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) => {
      await fn(db);
    }),
  };

  return { db, state };
}

function makeTestContext(options: {
  guildMasterRoleId?: string | null;
  officerRoleId?: string | null;
  commands?: Map<string, SlashCommandModule>;
  buttonHandlers?: BotContext['buttonHandlers'];
  selectHandlers?: BotContext['selectHandlers'];
  modalHandlers?: BotContext['modalHandlers'];
  dbPing?: () => Promise<number>;
  classRows?: Array<Record<string, unknown>>;
  profileRows?: Array<Record<string, unknown>>;
  guildRows?: Array<Record<string, unknown>>;
} = {}): { ctx: BotContext; state: MockDbState } {
  const { db, state } = makeMockDb({
    guildRows: options.guildRows ?? [
      {
        guildId: 'g1',
        name: 'Nghịch Thủy Hàn',
        timezone: 'Asia/Ho_Chi_Minh',
        activeSeasonKey: '2026-12',
        guildMasterRoleId: options.guildMasterRoleId ?? null,
        officerRoleId: options.officerRoleId ?? null,
        memberRoleId: null,
        defaultEventChannelId: null,
        welcomeChannelId: null,
      },
    ],
    classRows: options.classRows,
    profileRows: options.profileRows,
  });

  const ctx: BotContext = {
    env: makeTestEnv(),
    db: db as never,
    dbPing: options.dbPing ?? (async () => 4),
    logger: createLogger('bot-test', { writeToFile: false, level: 'debug' }),
    diagnostics: new RuntimeDiagnostics(),
    commands: options.commands ?? createCommands(),
    buttonHandlers: options.buttonHandlers ?? [],
    selectHandlers: options.selectHandlers ?? [],
    modalHandlers: options.modalHandlers ?? [],
  };

  return { ctx, state };
}

function makeMember(options: {
  roleIds?: string[];
  isAdmin?: boolean;
  hasManageGuild?: boolean;
} = {}) {
  const roleMap = new Map((options.roleIds ?? []).map((id) => [id, { id }]));
  return {
    roles: { cache: roleMap },
    permissions: {
      has: vi.fn((perm: bigint) => {
        if (perm === PermissionFlagsBits.Administrator) return Boolean(options.isAdmin);
        if (perm === PermissionFlagsBits.ManageGuild) return Boolean(options.hasManageGuild);
        return false;
      }),
    },
  };
}

function makeChatInputInteraction(overrides: Record<string, unknown> = {}) {
  const reply = vi.fn(async () => undefined);
  const deferReply = vi.fn(async () => undefined);
  const editReply = vi.fn(async () => undefined);
  const followUp = vi.fn(async () => undefined);

  return {
    id: 'int-1',
    guildId: 'g1',
    guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
    user: { id: 'u1', tag: 'Player#0001' },
    client: {
      ws: { ping: 24 },
      guilds: { cache: new Map([['g1', {}]]) },
      application: undefined,
    },
    commandName: 'setup',
    member: makeMember(),
    replied: false,
    deferred: false,
    ephemeral: true,
    isChatInputCommand: () => true,
    isAutocomplete: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    isMessageComponent: () => false,
    reply,
    deferReply,
    editReply,
    followUp,
    options: {
      getSubcommand: vi.fn(() => 'init'),
      getString: vi.fn(() => null),
      getInteger: vi.fn(() => null),
      getBoolean: vi.fn(() => null),
      getAttachment: vi.fn(() => null),
      getRole: vi.fn(() => null),
      getChannel: vi.fn(() => null),
      getUser: vi.fn(() => null),
    },
    ...overrides,
  };
}

describe('Interaction Router, RBAC Guard & Commands', () => {
  afterEach(() => {
    clearRecentLogs();
    vi.restoreAllMocks();
  });

  it('blocks MEMBER from GUILD_MASTER and OFFICER commands using MessageFlags.Ephemeral', async () => {
    const gmExecute = vi.fn();
    const officerExecute = vi.fn();
    const commands = new Map<string, SlashCommandModule>([
      ['setup', { data: classCommand.data, minTier: 'GUILD_MASTER', execute: gmExecute }],
      ['team', { data: classCommand.data, minTier: 'OFFICER', execute: officerExecute }],
    ]);

    const { ctx } = makeTestContext({
      guildMasterRoleId: 'gm-role',
      officerRoleId: 'off-role',
      commands,
    });

    const gmInteraction = makeChatInputInteraction({ commandName: 'setup' });
    await routeInteraction(gmInteraction as never, ctx);

    expect(gmExecute).not.toHaveBeenCalled();
    expect(gmInteraction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const officerInteraction = makeChatInputInteraction({ id: 'int-2', commandName: 'team' });
    await routeInteraction(officerInteraction as never, ctx);

    expect(officerExecute).not.toHaveBeenCalled();
    expect(officerInteraction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );
  });

  it('blocks OFFICER from GUILD_MASTER command while allowing OFFICER commands', async () => {
    const gmExecute = vi.fn();
    const officerExecute = vi.fn();
    const commands = new Map<string, SlashCommandModule>([
      ['setup', { data: classCommand.data, minTier: 'GUILD_MASTER', execute: gmExecute }],
      ['team', { data: classCommand.data, minTier: 'OFFICER', execute: officerExecute }],
    ]);

    const { ctx } = makeTestContext({
      guildMasterRoleId: 'gm-role',
      officerRoleId: 'off-role',
      commands,
    });

    const officerMember = makeMember({ roleIds: ['off-role'] });

    const setupInteraction = makeChatInputInteraction({
      commandName: 'setup',
      member: officerMember,
    });
    await routeInteraction(setupInteraction as never, ctx);
    expect(gmExecute).not.toHaveBeenCalled();
    expect(setupInteraction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const teamInteraction = makeChatInputInteraction({
      id: 'int-3',
      commandName: 'team',
      member: officerMember,
    });
    await routeInteraction(teamInteraction as never, ctx);
    expect(officerExecute).toHaveBeenCalledTimes(1);
  });

  it('re-verifies RBAC on button, select menu, and modal handlers using MessageFlags.Ephemeral', async () => {
    const buttonExecute = vi.fn();
    const selectExecute = vi.fn();
    const modalExecute = vi.fn();

    const { ctx } = makeTestContext({
      guildMasterRoleId: 'gm-role',
      officerRoleId: 'off-role',
      buttonHandlers: [
        { prefix: 'evt:noshow-confirm:', minTier: 'OFFICER', execute: buttonExecute },
      ] as ComponentHandler<never>[],
      selectHandlers: [
        { prefix: 'team:lane:', minTier: 'OFFICER', execute: selectExecute },
      ] as ComponentHandler<never>[],
      modalHandlers: [
        { prefix: 'setup:rules:', minTier: 'GUILD_MASTER', execute: modalExecute },
      ] as ComponentHandler<never>[],
    });

    const baseMember = makeMember({ roleIds: ['member-role'] });

    const buttonReply = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'btn-1',
        guildId: 'g1',
        user: { id: 'member-1' },
        customId: 'evt:noshow-confirm:evt-42',
        member: baseMember,
        replied: false,
        deferred: false,
        isChatInputCommand: () => false,
        isAutocomplete: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isMessageComponent: () => true,
        reply: buttonReply,
      } as never,
      ctx,
    );
    expect(buttonExecute).not.toHaveBeenCalled();
    expect(buttonReply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const selectReply = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'sel-1',
        guildId: 'g1',
        user: { id: 'member-1' },
        customId: 'team:lane:sq-1',
        member: baseMember,
        replied: false,
        deferred: false,
        isChatInputCommand: () => false,
        isAutocomplete: () => false,
        isButton: () => false,
        isStringSelectMenu: () => true,
        isModalSubmit: () => false,
        isMessageComponent: () => true,
        reply: selectReply,
      } as never,
      ctx,
    );
    expect(selectExecute).not.toHaveBeenCalled();
    expect(selectReply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const modalReply = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'mod-1',
        guildId: 'g1',
        user: { id: 'off-1' },
        customId: 'setup:rules:modal',
        member: makeMember({ roleIds: ['off-role'] }),
        replied: false,
        deferred: false,
        isChatInputCommand: () => false,
        isAutocomplete: () => false,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => true,
        isMessageComponent: () => false,
        reply: modalReply,
      } as never,
      ctx,
    );
    expect(modalExecute).not.toHaveBeenCalled();
    expect(modalReply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    await routeInteraction(
      {
        id: 'btn-2',
        guildId: 'g1',
        user: { id: 'off-1' },
        customId: 'evt:noshow-confirm:evt-42',
        member: makeMember({ roleIds: ['off-role'] }),
        replied: false,
        deferred: false,
        isChatInputCommand: () => false,
        isAutocomplete: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isMessageComponent: () => true,
        reply: vi.fn(),
      } as never,
      ctx,
    );
    expect(buttonExecute).toHaveBeenCalledTimes(1);
  });

  it('catches throws inside command.execute, logs correlationId: interaction.id, and sends safe Ephemeral reply', async () => {
    clearRecentLogs();
    const throwingCommand: SlashCommandModule = {
      data: debugCommand.data,
      minTier: 'MEMBER',
      execute: vi.fn(async () => {
        throw new Error('DB connection dropped mid-command');
      }),
    };

    const { ctx } = makeTestContext({
      commands: new Map([['boom', throwingCommand]]),
    });

    const interaction = makeChatInputInteraction({
      id: 'corr-777',
      commandName: 'boom',
    });

    await expect(routeInteraction(interaction as never, ctx)).resolves.toBeUndefined();

    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const errLogs = getRecentLogs({ level: 'error', limit: 10 });
    expect(errLogs).toHaveLength(1);
    expect(errLogs[0].correlationId).toBe('corr-777');
  });

  it('uses editReply for deferred ephemeral component errors and followUp for deferUpdate() component errors', async () => {
    const { ctx } = makeTestContext({
      buttonHandlers: [
        {
          prefix: 'comp:ephem-defer:',
          minTier: 'MEMBER',
          execute: vi.fn(async (interaction) => {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            throw new Error('ephemeral deferred component failure');
          }),
        },
        {
          prefix: 'comp:update-defer:',
          minTier: 'MEMBER',
          execute: vi.fn(async (interaction) => {
            await interaction.deferUpdate();
            throw new Error('deferUpdate component failure');
          }),
        },
      ] as ComponentHandler<never>[],
    });

    const ephemButton = {
      id: 'comp-err-1',
      guildId: 'g1',
      user: { id: 'u1' },
      customId: 'comp:ephem-defer:1',
      member: makeMember(),
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => true,
      deferReply: vi.fn(async function (this: { deferred: boolean; ephemeral: boolean | null }) {
        this.deferred = true;
        this.ephemeral = true;
      }),
      reply: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };

    await routeInteraction(ephemButton as never, ctx);
    expect(ephemButton.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('comp-err-1'),
      }),
    );
    expect(ephemButton.followUp).not.toHaveBeenCalled();
    expect(ephemButton.reply).not.toHaveBeenCalled();

    const updateButton = {
      id: 'comp-err-2',
      guildId: 'g1',
      user: { id: 'u1' },
      customId: 'comp:update-defer:1',
      member: makeMember(),
      replied: false,
      deferred: false,
      ephemeral: null as boolean | null,
      isChatInputCommand: () => false,
      isAutocomplete: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => true,
      deferUpdate: vi.fn(async function (this: { deferred: boolean }) {
        this.deferred = true;
      }),
      reply: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    };

    await routeInteraction(updateButton as never, ctx);
    expect(updateButton.followUp).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('comp-err-2'),
        flags: MessageFlags.Ephemeral,
      }),
    );
    expect(updateButton.editReply).not.toHaveBeenCalled();
    expect(updateButton.reply).not.toHaveBeenCalled();
  });

  it('executes /setup init and /setup sheet cleanly and extracts valid Google Sheet IDs', async () => {
    expect(
      extractGoogleSheetId(
        'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0',
      ),
    ).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
    expect(
      extractGoogleSheetId(
        'docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit?usp=sharing',
      ),
    ).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
    expect(extractGoogleSheetId('  1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms  ')).toBe(
      '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
    );

    expect(extractGoogleSheetId('')).toBeNull();
    expect(extractGoogleSheetId('short')).toBeNull();
    expect(extractGoogleSheetId('invalid sheet id with spaces')).toBeNull();
    expect(
      extractGoogleSheetId('https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'),
    ).toBeNull();
    expect(
      extractGoogleSheetId('https://evil.example.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'),
    ).toBeNull();

    const { ctx, state } = makeTestContext({ guildMasterRoleId: 'gm-role' });
    const gmMember = makeMember({ roleIds: ['gm-role'] });

    const initInteraction = makeChatInputInteraction({
      id: 'setup-init-1',
      commandName: 'setup',
      member: gmMember,
      options: {
        getSubcommand: vi.fn(() => 'init'),
        getRole: vi.fn((name: string) =>
          name === 'officer_role' ? { id: 'new-off-role' } : null,
        ),
        getChannel: vi.fn((name: string) =>
          name === 'event_channel' ? { id: 'evt-ch-1' } : null,
        ),
      },
    });
    await routeInteraction(initInteraction as never, ctx);

    expect(initInteraction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(state.classRows).toHaveLength(10);
    expect(state.guildRows[0]).toMatchObject({
      officerRoleId: 'new-off-role',
      defaultEventChannelId: 'evt-ch-1',
    });
    expect(initInteraction.editReply).toHaveBeenCalledTimes(1);

    const sheetInteraction = makeChatInputInteraction({
      id: 'setup-sheet-1',
      commandName: 'setup',
      member: gmMember,
      options: {
        getSubcommand: vi.fn(() => 'sheet'),
        getString: vi.fn(
          () => 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit',
        ),
        getBoolean: vi.fn(() => true),
      },
    });
    await routeInteraction(sheetInteraction as never, ctx);
    expect(state.guildRows[0]).toMatchObject({
      googleSheetId: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
      sheetSyncEnabled: true,
    });
    expect(sheetInteraction.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );
  });

  it('executes /profile set, /profile view, and class autocomplete excluding inactive and foreign-guild classes', async () => {
    const { ctx, state } = makeTestContext({
      classRows: [
        {
          id: 'cls-to-van',
          guildId: 'g1',
          code: 'to_van',
          nameVi: 'Tố Vấn',
          roleGroup: 'HEALER',
          emojiMarkup: '<:nth_to_van:999>',
          logoUrl: 'https://cdn.discordapp.com/emojis/999.png',
          colorHex: '#EC4899',
          sortOrder: 6,
          isActive: true,
        },
        {
          id: 'cls-thiet-y',
          guildId: 'g1',
          code: 'thiet_y',
          nameVi: 'Thiết Y',
          roleGroup: 'TANK',
          emojiMarkup: '🛡️',
          logoUrl: null,
          colorHex: '#C89B3C',
          sortOrder: 1,
          isActive: true,
        },
        {
          id: 'cls-inactive',
          guildId: 'g1',
          code: 'thuong_lan',
          nameVi: 'Thương Lan',
          roleGroup: 'TANK',
          emojiMarkup: '🌊',
          logoUrl: null,
          colorHex: '#0891B2',
          sortOrder: 9,
          isActive: false,
        },
        {
          id: 'cls-other-guild',
          guildId: 'g-other',
          code: 'to_van_other',
          nameVi: 'Tố Vấn Khác',
          roleGroup: 'HEALER',
          emojiMarkup: '🌸',
          logoUrl: null,
          colorHex: '#EC4899',
          sortOrder: 1,
          isActive: true,
        },
      ],
    });

    const respondAll = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'ac-all',
        guildId: 'g1',
        user: { id: 'u1' },
        commandName: 'profile',
        isChatInputCommand: () => false,
        isAutocomplete: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        options: {
          getFocused: () => ({ name: 'primary_class', value: '' }),
        },
        respond: respondAll,
      } as never,
      ctx,
    );
    expect(respondAll).toHaveBeenCalledWith([
      expect.objectContaining({ value: 'to_van' }),
      expect.objectContaining({ value: 'thiet_y' }),
    ]);

    const respond = vi.fn(async () => undefined);
    await routeInteraction(
      {
        id: 'ac-1',
        guildId: 'g1',
        user: { id: 'u1' },
        commandName: 'profile',
        isChatInputCommand: () => false,
        isAutocomplete: () => true,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        options: {
          getFocused: () => ({ name: 'primary_class', value: 'tố' }),
        },
        respond,
      } as never,
      ctx,
    );
    expect(respond).toHaveBeenCalledWith([
      expect.objectContaining({ value: 'to_van' }),
    ]);

    const setInteraction = makeChatInputInteraction({
      id: 'prof-set-1',
      commandName: 'profile',
      options: {
        getSubcommand: vi.fn(() => 'set'),
        getString: vi.fn((name: string) => {
          if (name === 'ign') return 'Bổng Ngoo';
          if (name === 'primary_class') return 'to_van';
          if (name === 'secondary_class') return 'thiet_y';
          return null;
        }),
        getInteger: vi.fn((name: string) => (name === 'combat_power' ? 185000 : null)),
      },
    });
    await routeInteraction(setInteraction as never, ctx);

    expect(setInteraction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(state.profileRows).toHaveLength(1);
    expect(state.profileRows[0]).toMatchObject({
      ign: 'Bổng Ngoo',
      primaryClassId: 'cls-to-van',
      secondaryClassId: 'cls-thiet-y',
      combatPower: 185000,
    });

    const viewInteraction = makeChatInputInteraction({
      id: 'prof-view-1',
      commandName: 'profile',
      options: {
        getSubcommand: vi.fn(() => 'view'),
        getUser: vi.fn(() => null),
      },
    });
    await routeInteraction(viewInteraction as never, ctx);
    expect(viewInteraction.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );
  });

  it('enforces per-subcommand RBAC in /class and handles list, add, toggle, and set-logo validation/upload', async () => {
    const { ctx, state } = makeTestContext({
      guildMasterRoleId: 'gm-role',
      officerRoleId: 'off-role',
      classRows: [
        {
          id: 'c1',
          guildId: 'g1',
          code: 'to_van',
          nameVi: 'Tố Vấn',
          roleGroup: 'HEALER',
          appEmojiId: null,
          emojiMarkup: '🌸',
          logoUrl: null,
          colorHex: '#EC4899',
          isActive: true,
          sortOrder: 6,
        },
      ],
    });

    const listInteraction = makeChatInputInteraction({
      id: 'cls-list-1',
      commandName: 'class',
      options: { getSubcommand: vi.fn(() => 'list') },
    });
    await routeInteraction(listInteraction as never, ctx);
    expect(listInteraction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(listInteraction.editReply).toHaveBeenCalledTimes(1);

    const addBlockedInteraction = makeChatInputInteraction({
      id: 'cls-add-blocked',
      commandName: 'class',
      options: { getSubcommand: vi.fn(() => 'add') },
    });
    await routeInteraction(addBlockedInteraction as never, ctx);
    expect(addBlockedInteraction.deferReply).not.toHaveBeenCalled();
    expect(addBlockedInteraction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const officerMember = makeMember({ roleIds: ['off-role'] });

    const addAllowedInteraction = makeChatInputInteraction({
      id: 'cls-add-ok',
      commandName: 'class',
      member: officerMember,
      options: {
        getSubcommand: vi.fn(() => 'add'),
        getString: vi.fn((name: string) => {
          if (name === 'code') return 'thieu_lam';
          if (name === 'name_vi') return 'Thiếu Lâm';
          if (name === 'role_group') return 'TANK';
          if (name === 'color_hex') return '#f59e0b';
          if (name === 'fallback_emoji') return '🔱';
          return null;
        }),
      },
    });
    await routeInteraction(addAllowedInteraction as never, ctx);
    expect(state.classRows.some((c) => c.code === 'thieu_lam')).toBe(true);

    const badMimeInteraction = makeChatInputInteraction({
      id: 'logo-bad-mime',
      commandName: 'class',
      member: officerMember,
      options: {
        getSubcommand: vi.fn(() => 'set-logo'),
        getString: vi.fn(() => 'to_van'),
        getAttachment: vi.fn(() => ({
          url: 'https://cdn.discordapp.com/attachments/1/2/anim.gif',
          contentType: 'image/gif',
          size: 1024,
        })),
      },
    });
    await routeInteraction(badMimeInteraction as never, ctx);
    expect(badMimeInteraction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const oversizedInteraction = makeChatInputInteraction({
      id: 'logo-too-big',
      commandName: 'class',
      member: officerMember,
      options: {
        getSubcommand: vi.fn(() => 'set-logo'),
        getString: vi.fn(() => 'to_van'),
        getAttachment: vi.fn(() => ({
          url: 'https://cdn.discordapp.com/attachments/1/2/huge.png',
          contentType: 'image/png',
          size: 5 * 1024 * 1024,
        })),
      },
    });
    await routeInteraction(oversizedInteraction as never, ctx);
    expect(oversizedInteraction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );

    const samplePng = await sharp({
      create: { width: 128, height: 128, channels: 4, background: { r: 236, g: 72, b: 153, alpha: 1 } },
    })
      .png()
      .toBuffer();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array(samplePng), { status: 200 }),
    );

    const createdEmoji = {
      id: 'app-emoji-555',
      name: 'nth_to_van_g1',
      imageURL: () => 'https://cdn.discordapp.com/emojis/app-emoji-555.png',
    };
    const appEmojisMock = {
      fetch: vi.fn(async () => new Map()),
      create: vi.fn(async () => createdEmoji),
      delete: vi.fn(async () => undefined),
    };

    const validLogoInteraction = makeChatInputInteraction({
      id: 'logo-ok',
      commandName: 'class',
      member: officerMember,
      client: {
        application: { emojis: appEmojisMock },
      },
      options: {
        getSubcommand: vi.fn(() => 'set-logo'),
        getString: vi.fn(() => 'to_van'),
        getAttachment: vi.fn(() => ({
          url: 'https://cdn.discordapp.com/attachments/1/2/logo.png',
          contentType: 'image/png',
          size: samplePng.byteLength,
        })),
      },
    });
    await routeInteraction(validLogoInteraction as never, ctx);
    expect(appEmojisMock.create).toHaveBeenCalledTimes(1);
    expect(validLogoInteraction.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );

    const toggleInteraction = makeChatInputInteraction({
      id: 'cls-toggle-1',
      commandName: 'class',
      member: officerMember,
      options: {
        getSubcommand: vi.fn(() => 'toggle'),
        getString: vi.fn(() => 'to_van'),
        getBoolean: vi.fn(() => false),
      },
    });
    await routeInteraction(toggleInteraction as never, ctx);
    expect(state.classRows.find((c) => c.code === 'to_van')?.isActive).toBe(false);
    expect(state.classRows.find((c) => c.code === 'thieu_lam')?.isActive).toBe(true);
  });

  it('creates Discord client with exact 5 required gateway intents and listens on Events.ClientReady', async () => {
    const client = createDiscordClient();
    expect(client).toBeInstanceOf(Client);
    expect(client.options.intents.toArray()).toEqual(
      expect.arrayContaining([
        'Guilds',
        'GuildMembers',
        'GuildMessages',
        'MessageContent',
        'GuildVoiceStates',
      ]),
    );
    expect(client.options.intents.has(GatewayIntentBits.Guilds)).toBe(true);
    expect(client.options.intents.has(GatewayIntentBits.GuildMembers)).toBe(true);
    expect(client.options.intents.has(GatewayIntentBits.GuildMessages)).toBe(true);
    expect(client.options.intents.has(GatewayIntentBits.MessageContent)).toBe(true);
    expect(client.options.intents.has(GatewayIntentBits.GuildVoiceStates)).toBe(true);

    const { ctx } = makeTestContext();
    const fakeClose = vi.fn(async () => undefined);
    const startDebugSpy = vi.fn(async () => ({
      url: 'http://127.0.0.1:3099',
      close: fakeClose,
    }));

    const onceSpy = vi.spyOn(client, 'once');
    registerClientReadyHandler(client, ctx, { startDebugServer: startDebugSpy });
    expect(onceSpy).toHaveBeenCalledWith(Events.ClientReady, expect.any(Function));

    const readyCallback = onceSpy.mock.calls[0]?.[1] as (c: unknown) => Promise<void>;
    await readyCallback({
      user: { tag: 'Bổng Ngoo#0001', id: 'bot-1' },
      ws: { ping: 28 },
      guilds: { cache: new Map([['g1', {}]]) },
    });

    expect(ctx.diagnostics.snapshot().gateway).toMatchObject({
      connected: true,
      pingMs: 28,
      guildCount: 1,
    });
    expect(startDebugSpy).toHaveBeenCalledTimes(1);
  });

  it('/debug health updates DB diagnostics via dbPing and replies with Ephemeral Embed', async () => {
    const dbPing = vi.fn(async () => 7);
    const { ctx } = makeTestContext({
      guildMasterRoleId: 'gm-role',
      dbPing,
    });
    ctx.diagnostics.setGatewayStatus({ connected: true, pingMs: 31, guildCount: 2 });

    const interaction = makeChatInputInteraction({
      id: 'dbg-1',
      commandName: 'debug',
      member: makeMember({ roleIds: ['gm-role'] }),
      options: {
        getSubcommand: vi.fn(() => 'health'),
      },
    });

    await routeInteraction(interaction as never, ctx);

    expect(dbPing).toHaveBeenCalledTimes(1);
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );
  });

  it('deploys slash commands via standalone REST helper to guild or global endpoint', async () => {
    const put = vi.fn(async () => undefined);

    const guildRes = await deploySlashCommands({
      token: 'tok',
      clientId: 'app-1',
      devGuildId: 'guild-99',
      rest: { put } as never,
    });
    expect(guildRes.scope).toBe('guild');
    expect(guildRes.commandNames).toEqual([
      'setup',
      'profile',
      'class',
      'debug',
      'event',
      'team',
      'points',
      'export',
      'stats',
      'overview',
      'help',
    ]);
    expect(put).toHaveBeenCalledWith(
      Routes.applicationGuildCommands('app-1', 'guild-99'),
      expect.objectContaining({ body: expect.any(Array) }),
    );

    const globalRes = await deploySlashCommands({
      token: 'tok',
      clientId: 'app-1',
      devGuildId: 'guild-99',
      global: true,
      rest: { put } as never,
    });
    expect(globalRes.scope).toBe('global');
    expect(put).toHaveBeenLastCalledWith(
      Routes.applicationCommands('app-1'),
      expect.objectContaining({ body: expect.any(Array) }),
    );
  });
});
