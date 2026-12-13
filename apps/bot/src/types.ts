import type {
  AutocompleteInteraction,
  ButtonInteraction,
  ChatInputCommandInteraction,
  ModalSubmitInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
  StringSelectMenuInteraction,
} from 'discord.js';
import type { AppDatabase } from '@nth/db';
import type { AppEnv, MemberTier, createLogger } from '@nth/shared';
import type { RuntimeDiagnostics } from './debug/runtime-state.js';
import type { PrefixCache } from './services/prefix.service.js';

export type BotLogger = ReturnType<typeof createLogger>;

export interface SheetsSyncScheduler {
  schedule(guildId: string, eventId?: string): void;
  flushNow(guildId: string): Promise<void>;
}

export interface SlashCommandModule {
  data:
    | SlashCommandBuilder
    | SlashCommandSubcommandsOnlyBuilder
    | SlashCommandOptionsOnlyBuilder;
  minTier: MemberTier;
  execute(interaction: ChatInputCommandInteraction, ctx: BotContext): Promise<void>;
  autocomplete?: (interaction: AutocompleteInteraction, ctx: BotContext) => Promise<void>;
}

export interface ComponentHandler<T> {
  prefix: string;
  minTier: MemberTier;
  execute(interaction: T, ctx: BotContext): Promise<void>;
}

export interface BotContext {
  env: AppEnv;
  db: AppDatabase;
  dbPing: () => Promise<number>;
  logger: BotLogger;
  diagnostics: RuntimeDiagnostics;
  commands: Map<string, SlashCommandModule>;
  buttonHandlers: ComponentHandler<ButtonInteraction>[];
  selectHandlers: ComponentHandler<StringSelectMenuInteraction>[];
  modalHandlers: ComponentHandler<ModalSubmitInteraction>[];
  sheetsSync?: SheetsSyncScheduler;
  prefixCache?: PrefixCache;
  iconsDir?: string;
}
