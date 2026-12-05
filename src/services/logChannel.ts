import type { Client, MessageCreateOptions } from "discord.js";
import { logger } from "../utils/logger";

/**
 * Posts to a log channel. Never throws: a broken log channel must not break
 * the action being logged. Mentions are always suppressed so logged content
 * can't ping anyone.
 */
export async function sendToLogChannel(
  client: Client,
  channelId: string,
  options: MessageCreateOptions,
): Promise<void> {
  try {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isSendable()) {
      logger.warn(`Log channel ${channelId} not found or not sendable`);
      return;
    }
    await channel.send({ ...options, allowedMentions: { parse: [] } });
  } catch (error) {
    logger.error(`Failed to send to log channel ${channelId}:`, error);
  }
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
