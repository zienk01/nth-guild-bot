import { describe, expect, it, vi } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import { MessageFlags, MessageFlagsBitField, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import {
  aiSettings,
  events,
  eventSignups,
  gameClasses,
  guilds,
  memberProfiles,
  ttsSettings,
} from '@nth/db';
import { createLogger, loadEnv } from '@nth/shared';
import { createCommandRegistry, createCommands } from '../src/commands/index.js';
import { buildHelpPage, helpCommand } from '../src/commands/help.js';
import { RuntimeDiagnostics } from '../src/debug/runtime-state.js';
import { routeInteraction } from '../src/events/interactionCreate.js';
import { handlePrefixMessage } from '../src/events/messageCreate.js';
import { PrefixCache } from '../src/services/prefix.service.js';
import type { BotContext } from '../src/types.js';

interface MockState {
  guildRows: Array<Record<string, unknown>>;
  classRows: Array<Record<string, unknown>>;
  profileRows: Array<Record<string, unknown>>;
  eventRows: Array<Record<string, unknown>>;
  signupRows: Array<Record<string, unknown>>;
}

function makeMockDb(initial: Partial<MockState> = {}) {
  const state: MockState = {
    guildRows: initial.guildRows ?? [
      {
        guildId: 'g1',
        name: 'Nghịch Thủy Hàn',
        timezone: 'Asia/Ho_Chi_Minh',
        activeSeasonKey: '2026-12',
        commandPrefix: 'boo',
        guildMasterRoleId: 'gm-role',
        officerRoleId: 'off-role',
        memberRoleId: null,
        defaultEventChannelId: null,
        welcomeChannelId: null,
        googleSheetId: null,
        sheetSyncEnabled: false,
      },
    ],
    classRows: initial.classRows ?? [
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
    ],
    profileRows: initial.profileRows ?? [
      {
        id: 'prof-u1',
        guildId: 'g1',
        discordUserId: 'u1',
        ign: 'Bổng Ngoo',
        primaryClassId: 'cls-to-van',
        secondaryClassId: null,
        combatPower: 188000,
        updatedAt: new Date('2026-12-13T10:00:00Z'),
      },
    ],
    eventRows: initial.eventRows ?? [
      {
        id: 'evt-12345678-aaaa',
        guildId: 'g1',
        title: 'Bang Chiến Tối Thứ 7',
        opponentName: 'Thanh Long',
        status: 'OPEN',
        maxPlayers: 60,
        partySize: 6,
        startAt: new Date('2026-12-14T13:00:00Z'),
        channelId: 'ch-1',
        messageId: 'msg-1',
        pinnedToMainSheet: true,
      },
    ],
    signupRows: initial.signupRows ?? [
      {
        id: 'sig-1',
        eventId: 'evt-12345678-aaaa',
        discordUserId: 'u1',
        status: 'CONFIRMED',
      },
    ],
  };

  function getRows(table: unknown): Array<Record<string, unknown>> {
    if (table === guilds) return state.guildRows;
    if (table === gameClasses) return state.classRows;
    if (table === memberProfiles) return state.profileRows;
    if (table === events) return state.eventRows;
    if (table === eventSignups) return state.signupRows;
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
      if (!colChunk || !paramChunk) return true;
      const propKey = colMap.get(colChunk.name) ?? colChunk.name;
      return row[propKey] === paramChunk.value;
    }

    const nested = chunks.filter(
      (c) => c !== null && typeof c === 'object' && 'queryChunks' in c,
    );
    if (nested.length === 0) return true;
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
        const rows = getRows(table);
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
              state.guildRows.push({ commandPrefix: 'boo', ...item });
            }
          } else if (table === ttsSettings || table === aiSettings || table === gameClasses) {
            // no-op
          }
        };
        const chain = Promise.resolve().then(applyInsert) as Promise<void> & {
          onConflictDoUpdate: () => Promise<void>;
          onConflictDoNothing: () => Promise<void>;
        };
        chain.onConflictDoUpdate = vi.fn(async () => applyInsert());
        chain.onConflictDoNothing = vi.fn(async () => applyInsert());
        return chain;
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((patch: Record<string, unknown>) => ({
        where: vi.fn((whereExpr?: unknown) => {
          const rows = getRows(table);
          const colMap = buildColumnMap(table);
          for (let i = 0; i < rows.length; i++) {
            if (matchesWhereExpr(colMap, rows[i], whereExpr)) {
              rows[i] = { ...rows[i], ...patch };
            }
          }
          return Promise.resolve(rows);
        }),
      })),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) => fn(db)),
  };

  return { db, state };
}

function makeCtx(initial: Partial<MockState> = {}) {
  const { db, state } = makeMockDb(initial);
  const ctx: BotContext = {
    env: loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'debug',
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: '1234567890',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/nth',
    }),
    db: db as never,
    dbPing: vi.fn(async () => 12),
    logger: createLogger('bot-test', { writeToFile: false, level: 'debug' }),
    diagnostics: new RuntimeDiagnostics(),
    commands: createCommands(),
    buttonHandlers: [],
    selectHandlers: [],
    modalHandlers: [],
    prefixCache: new PrefixCache(60_000),
  };
  return { ctx, state };
}

function makeMember(roleIds: string[] = [], isAdmin = false) {
  return {
    roles: { cache: new Map(roleIds.map((id) => [id, { id }])) },
    permissions: {
      has: vi.fn((perm: bigint) => perm === PermissionFlagsBits.Administrator && isAdmin),
    },
  };
}

function makeMessage(content: string, overrides: Record<string, unknown> = {}) {
  const reply = vi.fn(async (_payload: { content?: string; embeds?: unknown[] }) => undefined);
  return {
    id: 'msg-100',
    guildId: 'g1',
    guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
    author: { id: 'u1', bot: false },
    member: makeMember(),
    content,
    mentions: { users: { first: () => undefined } },
    channel: { send: vi.fn(async () => undefined) },
    client: {
      ws: { ping: 35 },
      user: { displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/bot.png' },
    },
    reply,
    ...overrides,
  };
}

describe('/help Slash Command, /setup prefix & boo Prefix Listener', () => {
  it('executes /help and renders current guild prefix and filtered categories', async () => {
    const { ctx } = makeCtx();

    const interaction = {
      id: 'int-help-1',
      guildId: 'g1',
      guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
      user: { id: 'u1' },
      member: makeMember(),
      client: { user: { displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/bot.png' } },
      commandName: 'help',
      replied: false,
      deferred: false,
      ephemeral: true,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getString: vi.fn(() => null),
      },
    };

    await routeInteraction(interaction as never, ctx);

    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const payload = (interaction.editReply.mock.calls[0] as [{ embeds: Array<{ toJSON(): { title?: string; description?: string; fields?: Array<{ name: string }> } }> }])[0];
    const embedJson = payload.embeds[0].toJSON();
    expect(embedJson.title).toContain('Bổng Ngoo');
    expect(JSON.stringify(embedJson)).not.toMatch(/[()]/);
    expect(embedJson.description).toContain('`boo`');
    expect(embedJson.fields).toHaveLength(4);
  });

  it('only suggests registered slash commands and fits long prefixes on every help page', () => {
    const commands = createCommands();
    const subcommands = new Set<string>();
    for (const cmd of commands.values()) {
      const data = cmd.data.toJSON();
      for (const option of data.options ?? []) {
        if (option.type === 1) subcommands.add(`/${data.name} ${option.name}`);
      }
    }
    for (const section of ['all', 'member', 'prefix', 'officer', 'gm'] as const) {
      const page = buildHelpPage('abcdefghij', section);
      const card = page.embeds[0].toJSON();
      const menu = page.components[0].components[0].toJSON();
      expect(menu.options.filter(o => o.default).map(o => o.value)).toEqual([section]);
      for (const field of card.fields ?? []) {
        expect(field.value.length).toBeLessThanOrEqual(1024);
        for (const [, name] of field.value.matchAll(/`(\/[\w-]+ [\w-]+)`/g)) {
          expect(subcommands.has(name), name).toBe(true);
        }
      }
    }
  });

  it('opens public help sections privately and switches private pages in place', async () => {
    const { ctx } = makeCtx();
    ctx.selectHandlers = createCommandRegistry().selectHandlers;
    const msg = makeMessage('boo help');
    await handlePrefixMessage(msg as never, ctx);
    const payload = JSON.parse(JSON.stringify(msg.reply.mock.calls[0][0]));
    const menu = payload.components[0].components[0];
    expect(menu.options.map((o: { value: string }) => o.value)).toEqual(['all', 'prefix', 'member', 'officer', 'gm']);
    ctx.prefixCache!.set('g1', 'x');
    const selection = {
      guildId: 'g1', guild: {}, id: 'menu1', client: msg.client, user: msg.author,
      customId: menu.custom_id, values: ['prefix'], message: { flags: new MessageFlagsBitField() },
      isAutocomplete: () => false, isChatInputCommand: () => false, isButton: () => false,
      isStringSelectMenu: () => true, deferReply: vi.fn(), deferUpdate: vi.fn(), editReply: vi.fn(),
    };
    await routeInteraction(selection as never, ctx);
    expect(selection.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const page = selection.editReply.mock.calls[0][0].embeds[0].toJSON();
    expect(page.fields).toHaveLength(1);
    expect(page.fields[0].value).toContain('x help');
    selection.message.flags.add(MessageFlags.Ephemeral);
    selection.values = ['officer'];
    await routeInteraction(selection as never, ctx);
    expect(selection.deferUpdate).toHaveBeenCalledTimes(1);
    expect(selection.editReply.mock.calls[1][0].embeds[0].toJSON().fields[0].value).toContain('/team move');
  });

  it('shows class and power on the profile card without raw role identifiers', async () => {
    const { ctx } = makeCtx();
    const msg = makeMessage('boo profile');
    await handlePrefixMessage(msg as never, ctx);
    const card = JSON.parse(JSON.stringify(msg.reply.mock.calls[0][0])).embeds[0];
    expect(card.title).toBe('Bổng Ngoo');
    expect(card.author.name).toContain('Trị liệu');
    expect(card.thumbnail.url).toContain('999.png');
    expect(JSON.stringify(card)).toContain('188,000');
  });

  it('allows GUILD_MASTER to update prefix via /setup prefix and updates PrefixCache immediately', async () => {
    const { ctx, state } = makeCtx();

    const gmInteraction = {
      id: 'int-prefix-1',
      guildId: 'g1',
      guild: { name: 'Nghịch Thủy Hàn', ownerId: 'owner-999' },
      user: { id: 'gm-1' },
      member: makeMember(['gm-role']),
      client: { user: { displayAvatarURL: () => '' } },
      commandName: 'setup',
      replied: false,
      deferred: false,
      ephemeral: true,
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      isMessageComponent: () => false,
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
      options: {
        getSubcommand: vi.fn(() => 'prefix'),
        getString: vi.fn(() => 'n!'),
      },
    };

    await routeInteraction(gmInteraction as never, ctx);

    expect(state.guildRows[0].commandPrefix).toBe('n!');
    expect(await ctx.prefixCache!.get(ctx.db, 'g1')).toBe('n!');
    expect(gmInteraction.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );
  });

  it('links to a guild bot install if slash works without bot membership', async () => {
    const { ctx } = makeCtx();
    const interaction = {
      guildId: 'g1', guild: null, applicationId: '12345', client: {},
      options: { getString: () => null }, deferReply: vi.fn(), editReply: vi.fn(),
    };
    await helpCommand.execute(interaction as never, ctx);
    const result = interaction.editReply.mock.calls[0][0];
    const url = new URL(result.content.match(/https:\/\/discord\.com\/oauth2\/authorize\?[^)\s]+/)[0]);
    expect(url.searchParams.get('client_id')).toBe('12345');
    expect(url.searchParams.get('guild_id')).toBe('g1');
    expect(url.searchParams.get('integration_type')).toBe('0');
    expect(url.searchParams.get('scope')?.split(' ')).toContain('bot');
    expect(url.searchParams.get('permissions')).toBe('274878024704');
    expect(result.embeds).toHaveLength(1);
  });

  it('explains missing channel permissions for an installed bot', async () => {
    const { ctx } = makeCtx();
    const interaction = {
      guildId: 'g1', guild: {}, client: {}, appPermissions: new PermissionsBitField(['ViewChannel']),
      options: { getString: () => null }, deferReply: vi.fn(), editReply: vi.fn(),
    };
    await helpCommand.execute(interaction as never, ctx);
    const result = interaction.editReply.mock.calls[0][0];
    expect(result.content).toContain('SendMessages');
    expect(result.content).not.toContain('ViewChannel');
  });

  it('varies short greetings without a role label or command tutorial even before setup', async () => {
    const { ctx } = makeCtx({ guildRows: [] });
    let previous = '';
    for (const input of ['boo', 'boo ơi', 'boo oi', 'BOO', 'boo ơi']) {
      const msg = makeMessage(input);
      await handlePrefixMessage(msg as never, ctx);
      expect(msg.reply).toHaveBeenCalledTimes(1);
      const [{ content }] = msg.reply.mock.calls[0];
      expect(content).toContain('Bổng');
      expect(content).not.toMatch(/[()`]|Tố Vấn|help/i);
      expect(content).not.toBe(previous);
      previous = content!;
    }
  });

  it('offers help with the current prefix on an unknown command', async () => {
    const { ctx } = makeCtx();
    ctx.prefixCache!.set('g1', 'x');
    const msg = makeMessage('x abc');
    await handlePrefixMessage(msg as never, ctx);
    expect(msg.reply).toHaveBeenCalledWith(expect.objectContaining({
      content: expect.stringContaining('x help'),
    }));
  });

  it('accepts spaced and compact help after a prefix change, isolated by guild', async () => {
    const { ctx } = makeCtx();
    const change = makeMessage('boo prefix x', { member: makeMember(['gm-role']) });
    await handlePrefixMessage(change as never, ctx);
    for (const content of ['x', 'x help', 'xhelp', 'XHELP prefix']) {
      const msg = makeMessage(content);
      await handlePrefixMessage(msg as never, ctx);
      expect(msg.reply, content).toHaveBeenCalledWith(expect.objectContaining(
        content === 'x' ? { content: expect.stringContaining('Bổng') } : { embeds: [expect.anything()] },
      ));
    }
    const other = makeMessage('boohelp', { guildId: 'g2' });
    await handlePrefixMessage(other as never, ctx);
    expect(other.reply).toHaveBeenCalledWith(expect.objectContaining({ embeds: [expect.anything()] }));
    const old = makeMessage('boo help');
    await handlePrefixMessage(old as never, ctx);
    expect(old.reply).not.toHaveBeenCalled();
  });

  it('rejects a multi-word prefix without saving just its first word', async () => {
    const { ctx, state } = makeCtx();
    const msg = makeMessage('boo prefix x y', { member: makeMember(['gm-role']) });
    await handlePrefixMessage(msg as never, ctx);
    expect(state.guildRows[0].commandPrefix).toBe('boo');
    expect(msg.reply).toHaveBeenCalledWith(expect.objectContaining({
      content: expect.stringContaining('khoảng trắng'),
    }));
  });

  it('contains a failed prefix lookup without replying to unrelated chat', async () => {
    const { ctx } = makeCtx();
    vi.spyOn(ctx.prefixCache!, 'get').mockRejectedValueOnce(new Error('DB unavailable'));
    const msg = makeMessage('xin chào');
    await expect(handlePrefixMessage(msg as never, ctx)).resolves.toBeUndefined();
    expect(msg.reply).not.toHaveBeenCalled();
    const next = makeMessage('boo help');
    await handlePrefixMessage(next as never, ctx);
    expect(next.reply).toHaveBeenCalledTimes(1);
  });

  it('ignores bot messages, DMs, and words like "booking" or "boom"', async () => {
    const { ctx } = makeCtx();

    const botMsg = makeMessage('boo help', { author: { id: 'bot-2', bot: true } });
    await handlePrefixMessage(botMsg as never, ctx);
    expect(botMsg.reply).not.toHaveBeenCalled();

    const dmMsg = makeMessage('boo help', { guildId: null });
    await handlePrefixMessage(dmMsg as never, ctx);
    expect(dmMsg.reply).not.toHaveBeenCalled();

    const normalWord = makeMessage('booking lich bang chien');
    await handlePrefixMessage(normalWord as never, ctx);
    expect(normalWord.reply).not.toHaveBeenCalled();

    const boomMsg = makeMessage('boom!');
    await handlePrefixMessage(boomMsg as never, ctx);
    expect(boomMsg.reply).not.toHaveBeenCalled();
  });

  it('handles bare "boo", "boo help", "boo ping", "boo class", "boo event", "boo profile", and slash guide', async () => {
    const { ctx } = makeCtx();

    const bare = makeMessage('boo');
    await handlePrefixMessage(bare as never, ctx);
    expect(bare.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('Bổng'),
        allowedMentions: { parse: [], repliedUser: true },
      }),
    );

    const helpMsg = makeMessage('Boo help prefix');
    await handlePrefixMessage(helpMsg as never, ctx);
    expect(helpMsg.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );

    const pingMsg = makeMessage('boo ping');
    await handlePrefixMessage(pingMsg as never, ctx);
    expect(ctx.dbPing).toHaveBeenCalledTimes(1);
    expect(pingMsg.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('12ms'),
      }),
    );

    const classMsg = makeMessage('boo class');
    await handlePrefixMessage(classMsg as never, ctx);
    expect(classMsg.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );

    const eventMsg = makeMessage('boo event');
    await handlePrefixMessage(eventMsg as never, ctx);
    expect(eventMsg.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );

    const profileMsg = makeMessage('boo profile');
    await handlePrefixMessage(profileMsg as never, ctx);
    expect(profileMsg.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.arrayContaining([expect.any(Object)]),
      }),
    );

    const teamGuide = makeMessage('boo team');
    await handlePrefixMessage(teamGuide as never, ctx);
    expect(teamGuide.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('/team auto-balance'),
      }),
    );
  });

  it('enforces GUILD_MASTER RBAC on "boo prefix <new>" and "boo overview", and applies new prefix immediately', async () => {
    const { ctx, state } = makeCtx();

    const deniedPrefix = makeMessage('boo prefix !');
    await handlePrefixMessage(deniedPrefix as never, ctx);
    expect(state.guildRows[0].commandPrefix).toBe('boo');
    expect(deniedPrefix.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('Bang Chủ'),
      }),
    );

    const deniedOverview = makeMessage('boo overview');
    await handlePrefixMessage(deniedOverview as never, ctx);
    expect(deniedOverview.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('Bang Chủ'),
      }),
    );

    const allowedPrefix = makeMessage('boo prefix !', {
      member: makeMember(['gm-role']),
    });
    await handlePrefixMessage(allowedPrefix as never, ctx);
    expect(state.guildRows[0].commandPrefix).toBe('!');

    // Old prefix "boo" no longer matches, new prefix "!" matches immediately
    const oldPrefixMsg = makeMessage('boo ping');
    await handlePrefixMessage(oldPrefixMsg as never, ctx);
    expect(oldPrefixMsg.reply).not.toHaveBeenCalled();

    const newPrefixMsg = makeMessage('!ping');
    await handlePrefixMessage(newPrefixMsg as never, ctx);
    expect(newPrefixMsg.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('Prefix: `!`'),
      }),
    );
  });
});
