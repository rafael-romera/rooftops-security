import { AuditLogEvent, Guild, PermissionFlagsBits } from "discord.js";
import { logger } from "../utils/logger";

export interface Executor {
  id: string;
  tag: string;
}

/**
 * Discord merges repeated MESSAGE_DELETE audit entries (same moderator, same
 * author, same channel) into one entry and just bumps `extra.count`, without
 * changing its timestamp. To attribute a deletion we remember each entry's
 * last-seen count and treat a count increase as a new deletion.
 */
const seenCounts = new Map<string, number>();
const FRESH_ENTRY_MS = 10_000;
// Audit log entries can land slightly after the gateway delete event.
const AUDIT_LOG_DELAY_MS = 1_500;

function canViewAuditLog(guild: Guild): boolean {
  return !!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog);
}

/** Seeds the count cache so pre-existing entries aren't mistaken for new ones. */
export async function primeAuditLogCache(guild: Guild): Promise<void> {
  if (!canViewAuditLog(guild)) {
    logger.warn(
      `Missing View Audit Log in ${guild.name}; "deleted by" will not be shown`,
    );
    return;
  }
  try {
    const logs = await guild.fetchAuditLogs({
      type: AuditLogEvent.MessageDelete,
      limit: 50,
    });
    for (const entry of logs.entries.values()) {
      seenCounts.set(entry.id, entry.extra.count);
    }
  } catch (error) {
    logger.warn(`Could not prime audit log cache for ${guild.name}:`, error);
  }
}

/**
 * Finds who deleted a message by `authorId` in `channelId`. Returns null when
 * the author deleted it themselves (Discord doesn't audit-log self-deletes)
 * or when it can't be determined.
 */
export async function findMessageDeleteExecutor(
  guild: Guild,
  authorId: string,
  channelId: string,
): Promise<Executor | null> {
  if (!canViewAuditLog(guild)) return null;

  await new Promise((resolve) => setTimeout(resolve, AUDIT_LOG_DELAY_MS));

  try {
    const logs = await guild.fetchAuditLogs({
      type: AuditLogEvent.MessageDelete,
      limit: 10,
    });

    let match: Executor | null = null;
    const now = Date.now();

    for (const entry of logs.entries.values()) {
      const previous = seenCounts.get(entry.id);
      const count = entry.extra.count;
      seenCounts.set(entry.id, count);

      if (match) continue;
      if (entry.targetId !== authorId || entry.extra.channel.id !== channelId) {
        continue;
      }

      const isNewEntry =
        previous === undefined && now - entry.createdTimestamp < FRESH_ENTRY_MS;
      const countIncreased = previous !== undefined && count > previous;

      if ((isNewEntry || countIncreased) && entry.executorId) {
        match = {
          id: entry.executorId,
          tag: entry.executor?.tag ?? entry.executorId,
        };
      }
    }

    return match;
  } catch (error) {
    logger.warn("Could not fetch audit logs for message deletion:", error);
    return null;
  }
}

/** Finds who bulk-deleted messages in `channelId` (another bot, usually). */
export async function findBulkDeleteExecutor(
  guild: Guild,
  channelId: string,
): Promise<Executor | null> {
  if (!canViewAuditLog(guild)) return null;

  await new Promise((resolve) => setTimeout(resolve, AUDIT_LOG_DELAY_MS));

  try {
    const logs = await guild.fetchAuditLogs({
      type: AuditLogEvent.MessageBulkDelete,
      limit: 5,
    });
    const now = Date.now();
    const entry = logs.entries.find(
      (e) =>
        e.targetId === channelId && now - e.createdTimestamp < FRESH_ENTRY_MS,
    );
    if (!entry?.executorId) return null;
    return { id: entry.executorId, tag: entry.executor?.tag ?? entry.executorId };
  } catch (error) {
    logger.warn("Could not fetch audit logs for bulk deletion:", error);
    return null;
  }
}
