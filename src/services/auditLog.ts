import { AuditLogEvent, Guild, PermissionFlagsBits } from "discord.js";
import { logger } from "../utils/logger";

export interface Executor {
  id: string;
  tag: string;
}

/** Deletions observed in the audit log since the previous poll. */
export interface DeleteDelta {
  executor: Executor;
  /** Author of the deleted message(s). */
  targetId: string;
  channelId: string;
  count: number;
  observedAt: number;
}

/**
 * Discord merges repeated MESSAGE_DELETE audit entries (same moderator, same
 * author, same channel) into one entry and just bumps `extra.count`, without
 * changing its timestamp. So we remember each entry's last-seen count and
 * turn every poll into "deltas": new entries and count increases.
 *
 * Deltas go into a per-guild pool and are *claimed* by whichever log entry
 * they belong to (a single cached deletion or an uncached batch), so one
 * audit entry is never attributed twice.
 */
const seenCounts = new Map<string, number>();
const unclaimed = new Map<string, DeleteDelta[]>();
const pollQueue = new Map<string, Promise<void>>();

const FRESH_ENTRY_MS = 10_000;
const DELTA_TTL_MS = 5 * 60_000;
// Audit log entries can land slightly after the gateway delete event.
export const AUDIT_LOG_DELAY_MS = 1_500;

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

/** Fetches the audit log and adds new deletions to the unclaimed pool. */
function pollMessageDeletes(guild: Guild): Promise<void> {
  // Serialize polls per guild: concurrent polls would read the same previous
  // counts and report the same deletions twice.
  const previous = pollQueue.get(guild.id) ?? Promise.resolve();
  const next = previous.then(async () => {
    try {
      const logs = await guild.fetchAuditLogs({
        type: AuditLogEvent.MessageDelete,
        limit: 50,
      });
      const now = Date.now();
      const pool = unclaimed.get(guild.id) ?? [];

      for (const entry of logs.entries.values()) {
        const count = entry.extra.count;
        const prev = seenCounts.get(entry.id);
        seenCounts.set(entry.id, count);

        const delta =
          prev === undefined
            ? now - entry.createdTimestamp < FRESH_ENTRY_MS
              ? count
              : 0
            : count - prev;
        if (delta <= 0 || !entry.executorId || !entry.targetId) continue;

        pool.push({
          executor: {
            id: entry.executorId,
            tag: entry.executor?.tag ?? entry.executorId,
          },
          targetId: entry.targetId,
          channelId: entry.extra.channel.id,
          count: delta,
          observedAt: now,
        });
      }

      unclaimed.set(
        guild.id,
        pool.filter((d) => now - d.observedAt < DELTA_TTL_MS),
      );
    } catch (error) {
      logger.warn("Could not fetch audit logs for message deletion:", error);
    }
  });
  pollQueue.set(guild.id, next);
  return next;
}

/**
 * Finds who deleted one cached message by `authorId` in `channelId`. Returns
 * null when the author deleted it themselves (Discord doesn't audit-log
 * self-deletes) or when it can't be determined.
 */
export async function findMessageDeleteExecutor(
  guild: Guild,
  authorId: string,
  channelId: string,
): Promise<Executor | null> {
  if (!canViewAuditLog(guild)) return null;
  await new Promise((resolve) => setTimeout(resolve, AUDIT_LOG_DELAY_MS));
  await pollMessageDeletes(guild);

  const pool = unclaimed.get(guild.id) ?? [];
  const index = pool.findIndex(
    (d) => d.targetId === authorId && d.channelId === channelId,
  );
  if (index === -1) return null;

  const delta = pool[index];
  // Claim one deletion; leave the rest for other messages.
  if (delta.count > 1) delta.count--;
  else pool.splice(index, 1);
  return delta.executor;
}

/**
 * Claims every audit-logged deletion in `channelId` not yet attributed to
 * another log entry. Used for batches of uncached deletions, where the author
 * isn't known up front. Returns an empty list without View Audit Log.
 */
export async function claimChannelDeletes(
  guild: Guild,
  channelId: string,
): Promise<DeleteDelta[]> {
  if (!canViewAuditLog(guild)) return [];
  await pollMessageDeletes(guild);

  const pool = unclaimed.get(guild.id) ?? [];
  const claimed = pool.filter((d) => d.channelId === channelId);
  unclaimed.set(
    guild.id,
    pool.filter((d) => d.channelId !== channelId),
  );
  return claimed;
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
