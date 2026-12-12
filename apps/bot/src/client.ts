import { Client, GatewayIntentBits } from 'discord.js';

export const REQUIRED_GATEWAY_INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMembers,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.MessageContent,
  GatewayIntentBits.GuildVoiceStates,
] as const;

/**
 * Create the Discord.js v14 Client with the minimal Gateway intents required across Phases 1-3.
 */
export function createDiscordClient(): Client {
  return new Client({
    intents: [...REQUIRED_GATEWAY_INTENTS],
  });
}
