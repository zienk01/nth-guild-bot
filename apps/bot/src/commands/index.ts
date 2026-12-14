import type {
  ButtonInteraction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from 'discord.js';
import type { ComponentHandler, SlashCommandModule } from '../types.js';
import {
  eventSignupButtonHandlers,
  eventSignupModalHandlers,
  eventSignupSelectHandlers,
} from '../interactions/event-signup.js';
import { classCommand } from './class.js';
import { debugCommand } from './debug.js';
import { eventCommand } from './event.js';
import { exportCommand } from './export.js';
import { helpCommand, helpSelectHandler } from './help.js';
import { overviewCommand } from './overview.js';
import { pointsCommand } from './points.js';
import { profileCommand } from './profile.js';
import { setupCommand } from './setup.js';
import { statsCommand } from './stats.js';
import { teamCommand } from './team.js';

export { setupCommand } from './setup.js';
export { profileCommand } from './profile.js';
export { classCommand } from './class.js';
export { debugCommand } from './debug.js';
export { eventCommand } from './event.js';
export { teamCommand } from './team.js';
export { pointsCommand } from './points.js';
export { exportCommand } from './export.js';
export { statsCommand } from './stats.js';
export { overviewCommand } from './overview.js';
export { helpCommand } from './help.js';

export interface CommandRegistry {
  commands: Map<string, SlashCommandModule>;
  buttonHandlers: ComponentHandler<ButtonInteraction>[];
  selectHandlers: ComponentHandler<StringSelectMenuInteraction>[];
  modalHandlers: ComponentHandler<ModalSubmitInteraction>[];
}

/**
 * Build the slash command map keyed by command name.
 */
export function createCommands(): Map<string, SlashCommandModule> {
  const list: SlashCommandModule[] = [
    setupCommand,
    profileCommand,
    classCommand,
    debugCommand,
    eventCommand,
    teamCommand,
    pointsCommand,
    exportCommand,
    statsCommand,
    overviewCommand,
    helpCommand,
  ];
  return new Map(list.map((cmd) => [cmd.data.name, cmd]));
}

/**
 * Build the full command and interactive component handler registry for BotContext.
 */
export function createCommandRegistry(): CommandRegistry {
  return {
    commands: createCommands(),
    buttonHandlers: [...eventSignupButtonHandlers],
    selectHandlers: [...eventSignupSelectHandlers, helpSelectHandler],
    modalHandlers: [...eventSignupModalHandlers],
  };
}
