import { EmbedBuilder, Events } from "discord.js";
import { LOG_CHANNELS } from "../../config";
import { findBulkDeleteExecutor } from "../../services/auditLog";
import { consumeBotDeletion } from "../../services/deletionTracker";
import { sendToLogChannel } from "../../services/logChannel";
import { recordDeletedMessages } from "../../services/messageLog";
import { buildTranscript, transcriptAttachment } from "../../services/transcript";
import { logger } from "../../utils/logger";
import { defineEvent } from "../types";

/**
 * Logs bulk deletions that didn't come from /purge (e.g. another bot's purge
 * command). /purge deletions are skipped since /purge logs them itself.
 */
export default defineEvent({
  name: Events.MessageBulkDelete,
  async execute(client, messages, channel) {
    // Check every ID (not short-circuiting) so each tracked entry is consumed.
    const remaining = messages.filter((m) => !consumeBotDeletion(m.id));
    if (remaining.size === 0) return;

    const deletedBy = await findBulkDeleteExecutor(channel.guild, channel.id);
    const uncached = remaining.filter((m) => m.partial).size;

    const embed = new EmbedBuilder()
      .setColor(0xff6b6b)
      .setTitle("Messages Bulk Deleted")
      .addFields(
        { name: "Channel", value: `<#${channel.id}>`, inline: true },
        { name: "Messages", value: remaining.size.toString(), inline: true },
        {
          name: "Deleted by",
          value: deletedBy ? `<@${deletedBy.id}>` : "Unknown",
          inline: true,
        },
      )
      .setTimestamp();
    if (uncached > 0) {
      embed.setDescription(
        `${uncached} message(s) were not cached; their content is unavailable.`,
      );
    }

    const transcript = buildTranscript(
      "BULK DELETE TRANSCRIPT",
      [
        `Channel: #${channel.name} (${channel.id})`,
        `Guild: ${channel.guild.name}`,
        `Deleted by: ${deletedBy ? `${deletedBy.tag} (${deletedBy.id})` : "Unknown"}`,
        `Deleted at: ${new Date().toISOString()}`,
      ],
      remaining.values(),
    );

    await Promise.all([
      sendToLogChannel(client, LOG_CHANNELS.deletedMessages, {
        embeds: [embed],
        files: [transcriptAttachment(`bulkdelete_${channel.id}`, transcript)],
      }),
      recordDeletedMessages(remaining.values(), { source: "bulk", deletedBy }),
    ]);

    logger.info(
      `Bulk delete - ${remaining.size} messages in ${channel.id} by ${deletedBy?.tag ?? "unknown"}`,
    );
  },
});
