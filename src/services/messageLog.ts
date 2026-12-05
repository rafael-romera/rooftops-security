import type { Message, PartialMessage } from "discord.js";
import { MessageLog, type DeletionSource } from "../database/models/MessageLog";
import { logger } from "../utils/logger";
import type { Executor } from "./auditLog";

export interface DeletionDetails {
  source: DeletionSource;
  deletedBy?: Executor | null;
  reason?: string;
}

/**
 * Stores deleted messages in MongoDB. Upserts by message ID so a message that
 * already has a (legacy) log entry doesn't trip the unique index. Never throws.
 */
export async function recordDeletedMessages(
  messages: Iterable<Message | PartialMessage>,
  details: DeletionDetails,
): Promise<void> {
  const operations = [];

  for (const message of messages) {
    if (!message.guildId) continue;
    operations.push({
      updateOne: {
        filter: { messageId: message.id },
        update: {
          $set: {
            guildId: message.guildId,
            channelId: message.channelId,
            messageId: message.id,
            authorId: message.author?.id,
            authorTag: message.author?.tag,
            content: message.content ?? undefined,
            attachments: message.attachments.map((a) => a.url),
            action: "deleted" as const,
            source: details.source,
            reason: details.reason,
            actionBy: details.deletedBy?.id,
            actionByTag: details.deletedBy?.tag,
          },
        },
        upsert: true,
      },
    });
  }

  if (operations.length === 0) return;

  try {
    await MessageLog.bulkWrite(operations, { ordered: false });
  } catch (error) {
    logger.error("Failed to store deleted message log(s):", error);
  }
}
