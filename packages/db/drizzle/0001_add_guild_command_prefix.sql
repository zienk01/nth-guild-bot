ALTER TABLE "guilds" ADD COLUMN IF NOT EXISTS "command_prefix" text DEFAULT 'boo' NOT NULL;
