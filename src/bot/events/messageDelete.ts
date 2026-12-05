import { EmbedBuilder, Events } from "discord.js";
import { LOG_CHANNELS } from "../../config";
import { findMessageDeleteExecutor } from "../../services/auditLog";
import { consumeBotDeletion } from "../../services/deletionTracker";
import { sendToLogChannel, truncate } from "../../services/logChannel";
import { recordDeletedMessages } from "../../services/messageLog";
import { logger } from "../../utils/logger";
import { defineEvent } from "../types";

export default defineEvent({
  name: Events.MessageDelete,
  async execute(client, message) {
    if (!message.inGuild()) return;
    // Filter and /purge deletions are logged by those features themselves.
    if (consumeBotDeletion(message.id)) return;

    const embed = new EmbedBuilder()
      .setColor(0xff6b6b)
      .setTitle("Message Deleted")
      .setFooter({ text: `Message ID: ${message.id}` })
      .setTimestamp();

    // Not in cache (sent before the bot started, or evicted): Discord only
    // tells us the IDs, so content and author are unknown.
    if (message.partial) {
      embed
        .setDescription("*Message was not cached — content and author unavailable.*")
        .addFields({ name: "Channel", value: `<#${message.channelId}>`, inline: true });
      await sendToLogChannel(client, LOG_CHANNELS.deletedMessages, { embeds: [embed] });
      return;
    }

    if (message.author.bot) return;

    const deletedBy = await findMessageDeleteExecutor(
      message.guild,
      message.author.id,
      message.channelId,
    );

    embed
      .setAuthor({
        name: message.author.tag,
        iconURL: message.author.displayAvatarURL({ size: 64 }),
      })
      .setDescription(
        message.content ? truncate(message.content, 4000) : "*No text content*",
      )
      .addFields(
        { name: "Author", value: `<@${message.author.id}>`, inline: true },
        { name: "Channel", value: `<#${message.channelId}>`, inline: true },
        {
          name: "Deleted by",
          value: deletedBy ? `<@${deletedBy.id}>` : "Author (or unknown)",
          inline: true,
        },
        {
          name: "Sent",
          value: `<t:${Math.floor(message.createdTimestamp / 1000)}:f>`,
          inline: true,
        },
      )
      .setFooter({ text: `User ID: ${message.author.id} • Message ID: ${message.id}` });

    if (message.attachments.size > 0) {
      const list = message.attachments
        .map((a) => `[${a.name}](${a.proxyURL})`)
        .join("\n");
      embed.addFields({
        name: `Attachments (${message.attachments.size})`,
        value: truncate(list, 1024),
      });
      // Best effort: Discord removes deleted attachments from its CDN shortly
      // after deletion, so the preview may not always load.
      const image = message.attachments.find((a) =>
        a.contentType?.startsWith("image/"),
      );
      if (image) embed.setImage(image.proxyURL);
    }

    if (message.stickers.size > 0) {
      embed.addFields({
        name: "Stickers",
        value: message.stickers.map((s) => s.name).join(", "),
      });
    }

    await Promise.all([
      sendToLogChannel(client, LOG_CHANNELS.deletedMessages, { embeds: [embed] }),
      recordDeletedMessages([message], {
        source: deletedBy ? "moderator" : "author",
        deletedBy,
      }),
    ]);

    logger.info(
      `Message deleted - author: ${message.author.tag}, deleted by: ${deletedBy?.tag ?? "author/unknown"}, channel: ${message.channelId}`,
    );
  },
});
