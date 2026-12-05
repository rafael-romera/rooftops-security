import type {
  ChatInputCommandInteraction,
  ClientEvents,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import type { BotClient } from "./client";

export interface BotCommand {
  data: {
    name: string;
    toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody;
  };
  execute(interaction: ChatInputCommandInteraction): Promise<void>;
}

export interface BotEvent<K extends keyof ClientEvents = keyof ClientEvents> {
  name: K;
  once?: boolean;
  execute(client: BotClient, ...args: ClientEvents[K]): Promise<void> | void;
}

/** Helper that keeps the event name and listener arguments in sync. */
export function defineEvent<K extends keyof ClientEvents>(
  event: BotEvent<K>,
): BotEvent<K> {
  return event;
}
