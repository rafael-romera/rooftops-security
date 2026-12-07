import {
  AttachmentBuilder,
  EmbedBuilder,
  SnowflakeUtil,
  type Client,
  type Guild,
} from "discord.js";
import { LOG_CHANNELS } from "../config";
import { logger } from "../utils/logger";
import { claimChannelDeletes, type DeleteDelta } from "./auditLog";
import { sendToLogChannel, truncate } from "./logChannel";

/**
 * Deletions of messages the bot never cached (sent before it started, or
 * evicted) only tell us the message and channel ID. Posting each one floods
 * the log during e.g. a user wiping their history, so they are grouped per
 * channel and posted as one summary after a short window.
 */
const BATCH_WINDOW_MS = 30_000;
const MAX_LINKS_IN_EMBED = 10;

interface PendingDeletion {
  messageId: string;
  sentAt: number;
  deletedAt: number;
}

interface Batch {
  guild: Guild;
  channelId: string;
  deletions: PendingDeletion[];
}

const batches = new Map<string, Batch>();

export function queueUncachedDeletion(
  client: Client,
  guild: Guild,
  channelId: string,
  messageId: string,
): void {
  const key = `${guild.id}:${channelId}`;
  let batch = batches.get(key);
  if (!batch) {
    batch = { guild, channelId, deletions: [] };
    batches.set(key, batch);
    setTimeout(() => {
      batches.delete(key);
      flush(client, batch!).catch((error) =>
        logger.error("Failed to log uncached deletions:", error),
      );
    }, BATCH_WINDOW_MS);
  }
  batch.deletions.push({
    messageId,
    sentAt: SnowflakeUtil.timestampFrom(messageId),
    deletedAt: Date.now(),
  });
}

async function flush(client: Client, batch: Batch): Promise<void> {
  const { guild, channelId, deletions } = batch;
  const total = deletions.length;

  // Our own deletions (filter, /purge) are logged by those features.
  const claimed = (await claimChannelDeletes(guild, channelId)).filter(
    (d) => d.executor.id !== client.user?.id,
  );

  const sent = deletions.map((d) => d.sentAt);
  const deleted = deletions.map((d) => d.deletedAt);
  const ts = (ms: number, style: string) => `<t:${Math.floor(ms / 1000)}:${style}>`;
  const range = (values: number[], style: string) => {
    const min = Math.min(...values);
    const max = Math.max(...values);
    return min === max ? ts(min, style) : `${ts(min, style)} – ${ts(max, style)}`;
  };

  const embed = new EmbedBuilder()
    .setColor(0xff6b6b)
    .setTitle(
      total === 1 ? "Uncached Message Deleted" : `${total} Uncached Messages Deleted`,
    )
    .setDescription(
      `${total === 1 ? "This message was" : "These messages were"} sent before the bot started (or fell out of its cache), so Discord didn't provide content or author.`,
    )
    .addFields(
      { name: "Channel", value: `<#${channelId}>`, inline: true },
      { name: "Deleted", value: range(deleted, "T"), inline: true },
      { name: "Originally sent", value: range(sent, total === 1 ? "f" : "d"), inline: true },
      { name: "Deleted by", value: truncate(describeDeleters(claimed, total), 1024) },
    )
    .setTimestamp();

  const link = (id: string) => `https://discord.com/channels/${guild.id}/${channelId}/${id}`;
  const sortedBySent = [...deletions].sort((a, b) => a.sentAt - b.sentAt);
  const links = sortedBySent
    .slice(0, MAX_LINKS_IN_EMBED)
    .map((d) => `[Sent ${ts(d.sentAt, "d")}](${link(d.messageId)})`)
    .join("\n");
  embed.addFields({
    name:
      total > MAX_LINKS_IN_EMBED
        ? `Jump to where they were (first ${MAX_LINKS_IN_EMBED}, full list attached)`
        : total === 1
          ? "Jump to where it was"
          : "Jump to where they were",
    value: links,
  });

  const files: AttachmentBuilder[] = [];
  if (total > MAX_LINKS_IN_EMBED) {
    const lines = [
      `Uncached deletions in channel ${channelId} (${guild.name})`,
      `Total: ${total}`,
      "",
      "Message ID | Originally sent (UTC) | Deleted (UTC) | Link",
      ...sortedBySent.map(
        (d) =>
          `${d.messageId} | ${new Date(d.sentAt).toISOString()} | ${new Date(d.deletedAt).toISOString()} | ${link(d.messageId)}`,
      ),
    ];
    files.push(
      new AttachmentBuilder(Buffer.from(lines.join("\n"), "utf8"), {
        name: `uncached_deletions_${channelId}.txt`,
      }),
    );
  }

  await sendToLogChannel(client, LOG_CHANNELS.deletedMessages, { embeds: [embed], files });
  logger.info(`Uncached deletions - ${total} in ${channelId}`);
}

/**
 * Summarizes audit-log attribution. Discord doesn't audit-log a user deleting
 * their own messages, so whatever isn't attributed was most likely deleted by
 * its author.
 */
function describeDeleters(claimed: DeleteDelta[], total: number): string {
  const grouped = new Map<string, { executorId: string; targetId: string; count: number }>();
  for (const d of claimed) {
    const key = `${d.executor.id}:${d.targetId}`;
    const entry = grouped.get(key) ?? { executorId: d.executor.id, targetId: d.targetId, count: 0 };
    entry.count += d.count;
    grouped.set(key, entry);
  }

  const lines = [...grouped.values()].map(
    (g) => `<@${g.executorId}> deleted ${g.count} by <@${g.targetId}>`,
  );
  const attributed = [...grouped.values()].reduce((n, g) => n + g.count, 0);
  const rest = Math.max(0, total - attributed);
  if (rest > 0) {
    lines.push(
      lines.length === 0
        ? `No audit log entry: deleted by ${total === 1 ? "its author" : "their author(s)"} (Discord doesn't log self-deletes), or unknown`
        : `${rest} with no audit log entry: deleted by their author(s), or unknown`,
    );
  }
  return lines.join("\n");
}
