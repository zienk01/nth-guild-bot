import type {
  AttendanceStatus,
  EventType,
  LedgerCategory,
  MatchResult,
  PointRules,
  RoleGroup,
  SignupStatus,
} from '@nth/shared';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

const INITIAL_POINT_RULES: PointRules = {
  bangChien: 10,
  scrim: 5,
  bench: 5,
  excused: 0,
  noShow: -5,
};

export type EventStatus = 'OPEN' | 'LOCKED' | 'COMPLETED' | 'CANCELLED';
export type WebSyncJobStatus = 'PENDING' | 'DONE' | 'FAILED';

export const guilds = pgTable('guilds', {
  guildId: text('guild_id').primaryKey(),
  name: text('name').notNull(),
  timezone: text('timezone').notNull().default('Asia/Ho_Chi_Minh'),
  activeSeasonKey: text('active_season_key').notNull(),
  commandPrefix: text('command_prefix').notNull().default('boo'),
  guildMasterRoleId: text('guild_master_role_id'),
  officerRoleId: text('officer_role_id'),
  memberRoleId: text('member_role_id'),
  defaultEventChannelId: text('default_event_channel_id'),
  welcomeChannelId: text('welcome_channel_id'),
  pointRules: jsonb('point_rules').$type<PointRules>().notNull().default(INITIAL_POINT_RULES),
  googleSheetId: text('google_sheet_id'),
  sheetSyncEnabled: boolean('sheet_sync_enabled').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const gameClasses = pgTable(
  'game_classes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.guildId, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    nameVi: text('name_vi').notNull(),
    roleGroup: text('role_group').$type<RoleGroup>().notNull(),
    appEmojiId: text('app_emoji_id'),
    emojiMarkup: text('emoji_markup').notNull().default('⚔️'),
    logoUrl: text('logo_url'),
    colorHex: text('color_hex').notNull().default('#C89B3C'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
  },
  (table) => [unique('game_classes_guild_id_code_unique').on(table.guildId, table.code)],
);

export const memberProfiles = pgTable(
  'member_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.guildId, { onDelete: 'cascade' }),
    discordUserId: text('discord_user_id').notNull(),
    ign: text('ign').notNull(),
    primaryClassId: uuid('primary_class_id').references(() => gameClasses.id, {
      onDelete: 'set null',
    }),
    secondaryClassId: uuid('secondary_class_id').references(() => gameClasses.id, {
      onDelete: 'set null',
    }),
    combatPower: integer('combat_power').notNull().default(0),
    preferredTtsVoice: text('preferred_tts_voice'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('member_profiles_guild_user_unique').on(table.guildId, table.discordUserId),
    index('member_profiles_primary_class_idx').on(table.primaryClassId),
    index('member_profiles_secondary_class_idx').on(table.secondaryClassId),
  ],
);

export const events = pgTable(
  'events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.guildId, { onDelete: 'cascade' }),
    eventType: text('event_type').$type<EventType>().notNull(),
    title: text('title').notNull(),
    description: text('description'),
    opponentName: text('opponent_name'),
    matchResult: text('match_result')
      .$type<MatchResult | 'PENDING'>()
      .notNull()
      .default('PENDING'),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    maxPlayers: integer('max_players').notNull().default(60),
    partySize: integer('party_size').notNull().default(6),
    channelId: text('channel_id'),
    messageId: text('message_id'),
    voiceChannelIds: jsonb('voice_channel_ids').$type<string[]>().notNull().default([]),
    voiceCategoryId: text('voice_category_id'),
    pinnedToMainSheet: boolean('pinned_to_main_sheet').notNull().default(false),
    discordScheduledEventId: text('discord_scheduled_event_id'),
    status: text('status').$type<EventStatus>().notNull().default('OPEN'),
    recurrenceCron: text('recurrence_cron'),
    remindBeforeMins: integer('remind_before_mins').notNull().default(60),
    reminderSent: boolean('reminder_sent').notNull().default(false),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('events_status_start_at_idx').on(table.status, table.startAt),
    index('events_guild_id_idx').on(table.guildId),
  ],
);

export const eventSignups = pgTable(
  'event_signups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    discordUserId: text('discord_user_id').notNull(),
    classId: uuid('class_id').references(() => gameClasses.id, { onDelete: 'set null' }),
    status: text('status').$type<SignupStatus>().notNull(),
    attendanceStatus: text('attendance_status')
      .$type<AttendanceStatus>()
      .notNull()
      .default('PENDING'),
    note: text('note'),
    combatPowerSnapshot: integer('combat_power_snapshot').notNull().default(0),
    signedAt: timestamp('signed_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('event_signups_event_user_unique').on(table.eventId, table.discordUserId),
    index('event_signups_class_id_idx').on(table.classId),
  ],
);

export const eventSquads = pgTable(
  'event_squads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    squadIndex: integer('squad_index').notNull(),
    name: text('name').notNull(),
    laneRole: text('lane_role'),
    maxSlots: integer('max_slots').notNull().default(6),
  },
  (table) => [unique('event_squads_event_squad_index_unique').on(table.eventId, table.squadIndex)],
);

export const squadAssignments = pgTable(
  'squad_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    squadId: uuid('squad_id')
      .notNull()
      .references(() => eventSquads.id, { onDelete: 'cascade' }),
    discordUserId: text('discord_user_id').notNull(),
    slotIndex: integer('slot_index').notNull(),
    isLeader: boolean('is_leader').notNull().default(false),
    assignedBy: text('assigned_by').notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('squad_assignments_event_user_unique').on(table.eventId, table.discordUserId),
    unique('squad_assignments_squad_slot_unique').on(table.squadId, table.slotIndex),
  ],
);

export const guildPointLedger = pgTable(
  'guild_point_ledger',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.guildId, { onDelete: 'cascade' }),
    discordUserId: text('discord_user_id').notNull(),
    eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
    seasonKey: text('season_key').notNull(),
    deltaPoints: integer('delta_points').notNull(),
    category: text('category').$type<LedgerCategory>().notNull(),
    reason: text('reason'),
    grantedBy: text('granted_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('guild_point_ledger_guild_season_user_idx').on(
      table.guildId,
      table.seasonKey,
      table.discordUserId,
    ),
    index('guild_point_ledger_event_user_category_idx').on(
      table.eventId,
      table.discordUserId,
      table.category,
    ),
  ],
);

export const ttsSettings = pgTable('tts_settings', {
  guildId: text('guild_id')
    .primaryKey()
    .references(() => guilds.guildId, { onDelete: 'cascade' }),
  autoTextChannelId: text('auto_text_channel_id'),
  defaultVoice: text('default_voice').notNull().default('vi-VN-HoaiMyNeural'),
  speechRate: text('speech_rate').notNull().default('+0%'),
  maxChars: integer('max_chars').notNull().default(250),
  idleDisconnectSecs: integer('idle_disconnect_secs').notNull().default(300),
  readAuthorName: boolean('read_author_name').notNull().default(false),
  ignoredPrefixes: jsonb('ignored_prefixes').$type<string[]>().notNull().default(['!', '/', '.']),
});

export const ttsDictionary = pgTable(
  'tts_dictionary',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.guildId, { onDelete: 'cascade' }),
    slang: text('slang').notNull(),
    spokenText: text('spoken_text').notNull(),
  },
  (table) => [unique('tts_dictionary_guild_slang_unique').on(table.guildId, table.slang)],
);

export const aiSettings = pgTable('ai_settings', {
  guildId: text('guild_id')
    .primaryKey()
    .references(() => guilds.guildId, { onDelete: 'cascade' }),
  welcomeEnabled: boolean('welcome_enabled').notNull().default(true),
  welcomePrompt: text('welcome_prompt'),
  chatSystemPrompt: text('chat_system_prompt'),
  allowedChannelIds: jsonb('allowed_channel_ids').$type<string[]>().notNull().default([]),
  cooldownSeconds: integer('cooldown_seconds').notNull().default(8),
  maxContextMessages: integer('max_context_messages').notNull().default(8),
});

export const webSyncJobs = pgTable(
  'web_sync_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.guildId, { onDelete: 'cascade' }),
    eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    status: text('status').$type<WebSyncJobStatus>().notNull().default('PENDING'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [
    index('web_sync_jobs_status_created_at_idx').on(table.status, table.createdAt),
    index('web_sync_jobs_guild_id_idx').on(table.guildId),
    index('web_sync_jobs_event_id_idx').on(table.eventId),
  ],
);

export type GuildRow = typeof guilds.$inferSelect;
export type NewGuildRow = typeof guilds.$inferInsert;
export type GameClassRow = typeof gameClasses.$inferSelect;
export type NewGameClassRow = typeof gameClasses.$inferInsert;
export type MemberProfileRow = typeof memberProfiles.$inferSelect;
export type NewMemberProfileRow = typeof memberProfiles.$inferInsert;
export type EventRow = typeof events.$inferSelect;
export type NewEventRow = typeof events.$inferInsert;
export type EventSignupRow = typeof eventSignups.$inferSelect;
export type NewEventSignupRow = typeof eventSignups.$inferInsert;
export type EventSquadRow = typeof eventSquads.$inferSelect;
export type NewEventSquadRow = typeof eventSquads.$inferInsert;
export type SquadAssignmentRow = typeof squadAssignments.$inferSelect;
export type NewSquadAssignmentRow = typeof squadAssignments.$inferInsert;
export type GuildPointLedgerRow = typeof guildPointLedger.$inferSelect;
export type NewGuildPointLedgerRow = typeof guildPointLedger.$inferInsert;
export type TtsSettingsRow = typeof ttsSettings.$inferSelect;
export type TtsDictionaryRow = typeof ttsDictionary.$inferSelect;
export type AiSettingsRow = typeof aiSettings.$inferSelect;
export type WebSyncJobRow = typeof webSyncJobs.$inferSelect;
export type NewWebSyncJobRow = typeof webSyncJobs.$inferInsert;
