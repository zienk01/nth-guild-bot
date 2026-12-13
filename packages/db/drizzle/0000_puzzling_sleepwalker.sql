CREATE TABLE "ai_settings" (
	"guild_id" text PRIMARY KEY NOT NULL,
	"welcome_enabled" boolean DEFAULT true NOT NULL,
	"welcome_prompt" text,
	"chat_system_prompt" text,
	"allowed_channel_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cooldown_seconds" integer DEFAULT 8 NOT NULL,
	"max_context_messages" integer DEFAULT 8 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_signups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"discord_user_id" text NOT NULL,
	"class_id" uuid,
	"status" text NOT NULL,
	"attendance_status" text DEFAULT 'PENDING' NOT NULL,
	"note" text,
	"combat_power_snapshot" integer DEFAULT 0 NOT NULL,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_signups_event_user_unique" UNIQUE("event_id","discord_user_id")
);
--> statement-breakpoint
CREATE TABLE "event_squads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"squad_index" integer NOT NULL,
	"name" text NOT NULL,
	"lane_role" text,
	"max_slots" integer DEFAULT 6 NOT NULL,
	CONSTRAINT "event_squads_event_squad_index_unique" UNIQUE("event_id","squad_index")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"event_type" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"opponent_name" text,
	"match_result" text DEFAULT 'PENDING' NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"max_players" integer DEFAULT 60 NOT NULL,
	"party_size" integer DEFAULT 6 NOT NULL,
	"channel_id" text,
	"message_id" text,
	"voice_channel_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"voice_category_id" text,
	"pinned_to_main_sheet" boolean DEFAULT false NOT NULL,
	"discord_scheduled_event_id" text,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"recurrence_cron" text,
	"remind_before_mins" integer DEFAULT 60 NOT NULL,
	"reminder_sent" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_classes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"code" text NOT NULL,
	"name_vi" text NOT NULL,
	"role_group" text NOT NULL,
	"app_emoji_id" text,
	"emoji_markup" text DEFAULT '⚔️' NOT NULL,
	"logo_url" text,
	"color_hex" text DEFAULT '#C89B3C' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "game_classes_guild_id_code_unique" UNIQUE("guild_id","code")
);
--> statement-breakpoint
CREATE TABLE "guild_point_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"discord_user_id" text NOT NULL,
	"event_id" uuid,
	"season_key" text NOT NULL,
	"delta_points" integer NOT NULL,
	"category" text NOT NULL,
	"reason" text,
	"granted_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "guilds" (
	"guild_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Ho_Chi_Minh' NOT NULL,
	"active_season_key" text NOT NULL,
	"guild_master_role_id" text,
	"officer_role_id" text,
	"member_role_id" text,
	"default_event_channel_id" text,
	"welcome_channel_id" text,
	"point_rules" jsonb DEFAULT '{"bangChien":10,"scrim":5,"bench":5,"excused":0,"noShow":-5}'::jsonb NOT NULL,
	"google_sheet_id" text,
	"sheet_sync_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"discord_user_id" text NOT NULL,
	"ign" text NOT NULL,
	"primary_class_id" uuid,
	"secondary_class_id" uuid,
	"combat_power" integer DEFAULT 0 NOT NULL,
	"preferred_tts_voice" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_profiles_guild_user_unique" UNIQUE("guild_id","discord_user_id")
);
--> statement-breakpoint
CREATE TABLE "squad_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"squad_id" uuid NOT NULL,
	"discord_user_id" text NOT NULL,
	"slot_index" integer NOT NULL,
	"is_leader" boolean DEFAULT false NOT NULL,
	"assigned_by" text NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "squad_assignments_event_user_unique" UNIQUE("event_id","discord_user_id"),
	CONSTRAINT "squad_assignments_squad_slot_unique" UNIQUE("squad_id","slot_index")
);
--> statement-breakpoint
CREATE TABLE "tts_dictionary" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"slang" text NOT NULL,
	"spoken_text" text NOT NULL,
	CONSTRAINT "tts_dictionary_guild_slang_unique" UNIQUE("guild_id","slang")
);
--> statement-breakpoint
CREATE TABLE "tts_settings" (
	"guild_id" text PRIMARY KEY NOT NULL,
	"auto_text_channel_id" text,
	"default_voice" text DEFAULT 'vi-VN-HoaiMyNeural' NOT NULL,
	"speech_rate" text DEFAULT '+0%' NOT NULL,
	"max_chars" integer DEFAULT 250 NOT NULL,
	"idle_disconnect_secs" integer DEFAULT 300 NOT NULL,
	"read_author_name" boolean DEFAULT false NOT NULL,
	"ignored_prefixes" jsonb DEFAULT '["!","/","."]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "web_sync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"event_id" uuid,
	"action" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_guild_id_guilds_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_class_id_game_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."game_classes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_squads" ADD CONSTRAINT "event_squads_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_guild_id_guilds_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_classes" ADD CONSTRAINT "game_classes_guild_id_guilds_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guild_point_ledger" ADD CONSTRAINT "guild_point_ledger_guild_id_guilds_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guild_point_ledger" ADD CONSTRAINT "guild_point_ledger_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD CONSTRAINT "member_profiles_guild_id_guilds_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD CONSTRAINT "member_profiles_primary_class_id_game_classes_id_fk" FOREIGN KEY ("primary_class_id") REFERENCES "public"."game_classes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD CONSTRAINT "member_profiles_secondary_class_id_game_classes_id_fk" FOREIGN KEY ("secondary_class_id") REFERENCES "public"."game_classes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "squad_assignments" ADD CONSTRAINT "squad_assignments_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "squad_assignments" ADD CONSTRAINT "squad_assignments_squad_id_event_squads_id_fk" FOREIGN KEY ("squad_id") REFERENCES "public"."event_squads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_dictionary" ADD CONSTRAINT "tts_dictionary_guild_id_guilds_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_settings" ADD CONSTRAINT "tts_settings_guild_id_guilds_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_sync_jobs" ADD CONSTRAINT "web_sync_jobs_guild_id_guilds_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_sync_jobs" ADD CONSTRAINT "web_sync_jobs_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_signups_class_id_idx" ON "event_signups" USING btree ("class_id");--> statement-breakpoint
CREATE INDEX "events_status_start_at_idx" ON "events" USING btree ("status","start_at");--> statement-breakpoint
CREATE INDEX "events_guild_id_idx" ON "events" USING btree ("guild_id");--> statement-breakpoint
CREATE INDEX "guild_point_ledger_guild_season_user_idx" ON "guild_point_ledger" USING btree ("guild_id","season_key","discord_user_id");--> statement-breakpoint
CREATE INDEX "guild_point_ledger_event_user_category_idx" ON "guild_point_ledger" USING btree ("event_id","discord_user_id","category");--> statement-breakpoint
CREATE INDEX "member_profiles_primary_class_idx" ON "member_profiles" USING btree ("primary_class_id");--> statement-breakpoint
CREATE INDEX "member_profiles_secondary_class_idx" ON "member_profiles" USING btree ("secondary_class_id");--> statement-breakpoint
CREATE INDEX "web_sync_jobs_status_created_at_idx" ON "web_sync_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "web_sync_jobs_guild_id_idx" ON "web_sync_jobs" USING btree ("guild_id");--> statement-breakpoint
CREATE INDEX "web_sync_jobs_event_id_idx" ON "web_sync_jobs" USING btree ("event_id");