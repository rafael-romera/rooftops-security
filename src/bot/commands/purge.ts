import {
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type GuildTextBasedChannel,
  type Message,
} from "discord.js";
import { LOG_CHANNELS } from "../../config";
import { markBotDeletion } from "../../services/deletionTracker";
import { sendToLogChannel } from "../../services/logChannel";
import { recordDeletedMessages } from "../../services/messageLog";
import { buildTranscript, transcriptAttachment } from "../../services/transcript";
import { logger } from "../../utils/logger";
import type { BotCommand } from "../types";

// Discord refuses to bulk-delete messages older than 14 days.
const BULK_DELETE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const FETCH_LIMIT = 100;

const REQUIRED_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.ManageMessages,
];

interface ChannelScan {
  found: Message<true>[];
  scanned: number;
}

const command: BotCommand = {
  data: new SlashCommandBuilder()
    .setName("purge")
    .setDescription("Bulk-delete recent messages (newer than 14 days)")
    .addIntegerOption((option) =>
      option
        .setName("amount")
        .setDescription("Number of messages to delete (1-1000)")
        .setMinValue(1)
        .setMaxValue(1000)
        .setRequired(true),
    )
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription(
          "Only delete this user's messages (searches all channels unless a channel is given)",
        ),
    )
    .addChannelOption((option) =>
      option
        .setName("channel")
        .setDescription("Channel to purge (defaults to the current channel)")
        .addChannelTypes(
          ChannelType.GuildText,
          ChannelType.GuildAnnouncement,
          ChannelType.GuildVoice,
          ChannelType.GuildStageVoice,
          ChannelType.PublicThread,
          ChannelType.PrivateThread,
          ChannelType.AnnouncementThread,
        ),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setContexts(InteractionContextType.Guild),

  async execute(interaction) {
    if (!interaction.inCachedGuild() || !interaction.channel) {
      await interaction.reply({
        content: "This command can only be used in a server.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const amount = interaction.options.getInteger("amount", true);
    const user = interaction.options.getUser("user");
    const channelOption = interaction.options.getChannel("channel");
    const guild = interaction.guild;
    const me = guild.members.me!;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // Scope: explicit channel > all channels (user filter only) > current channel.
    let targets: GuildTextBasedChannel[];
    if (channelOption) {
      targets = [channelOption as GuildTextBasedChannel];
    } else if (user) {
      const all = await guild.channels.fetch();
      targets = [];
      for (const ch of all.values()) {
        if (ch?.isTextBased()) targets.push(ch);
      }
    } else {
      targets = [interaction.channel];
    }

    const usable = targets.filter((ch) =>
      ch.permissionsFor(me)?.has(REQUIRED_PERMISSIONS),
    );
    if (usable.length === 0) {
      await interaction.editReply(
        "I need **View Channel**, **Read Message History** and **Manage Messages** in the target channel(s).",
      );
      return;
    }

    const cutoff = Date.now() - BULK_DELETE_MAX_AGE_MS;
    // With a user filter not every message matches, so scan further (bounded).
    const scanCap = user ? Math.min(amount * 10, 1000) : amount;
    const scans = await Promise.all(
      usable.map((ch) => scanChannel(ch, amount, scanCap, cutoff, user?.id)),
    );

    const toDelete = scans
      .flatMap((s) => s.found)
      .sort((a, b) => b.createdTimestamp - a.createdTimestamp)
      .slice(0, amount);
    const scanned = scans.reduce((n, s) => n + s.scanned, 0);

    if (toDelete.length === 0) {
      await interaction.editReply(
        user
          ? `No messages from ${user} found in the last ${scanned} message(s) scanned (only messages newer than 14 days can be purged).`
          : "No messages newer than 14 days found to delete.",
      );
      return;
    }

    // Group per channel and bulk-delete.
    const byChannel = new Map<string, Message<true>[]>();
    for (const msg of toDelete) {
      const list = byChannel.get(msg.channelId) ?? [];
      list.push(msg);
      byChannel.set(msg.channelId, list);
    }

    const deleted: Message<true>[] = [];
    const failedChannels: string[] = [];
    for (const [channelId, msgs] of byChannel) {
      const channel = msgs[0].channel;
      markBotDeletion(msgs.map((m) => m.id));
      try {
        const result = await channel.bulkDelete(msgs, true);
        deleted.push(...msgs.filter((m) => result.has(m.id)));
      } catch (error) {
        logger.warn(`Purge: bulkDelete failed in ${channelId}:`, error);
        failedChannels.push(channelId);
      }
    }

    const channelCount = new Set(deleted.map((m) => m.channelId)).size;
    let reply = `✅ Deleted ${deleted.length} message(s) across ${channelCount} channel(s).`;
    if (failedChannels.length > 0) {
      reply += `\n⚠️ Failed in: ${failedChannels.map((id) => `<#${id}>`).join(", ")}`;
    }
    await interaction.editReply(reply);

    if (deleted.length === 0) return;

    const scope = channelOption
      ? `<#${channelOption.id}>`
      : user
        ? `All channels (${channelCount} affected)`
        : `<#${interaction.channelId}>`;

    const embed = new EmbedBuilder()
      .setColor(0x9400d3)
      .setTitle("Messages Purged")
      .addFields(
        { name: "Moderator", value: `<@${interaction.user.id}>`, inline: true },
        { name: "Deleted", value: `${deleted.length} / ${amount} requested`, inline: true },
        { name: "Scope", value: scope, inline: true },
      )
      .setFooter({ text: `Moderator ID: ${interaction.user.id}` })
      .setTimestamp();
    if (user) {
      embed.addFields({ name: "User filter", value: `<@${user.id}> (${user.tag})`, inline: true });
    }

    const transcript = buildTranscript(
      "MESSAGE PURGE TRANSCRIPT",
      [
        `Guild: ${guild.name}`,
        `Moderator: ${interaction.user.tag} (${interaction.user.id})`,
        `Scope: ${channelOption ? `#${channelOption.name}` : user ? "All channels" : `#${interaction.channel.name}`}`,
        ...(user ? [`User filter: ${user.tag} (${user.id})`] : []),
        `Purged at: ${new Date().toISOString()}`,
      ],
      deleted,
    );

    await Promise.all([
      sendToLogChannel(interaction.client, LOG_CHANNELS.purges, {
        embeds: [embed],
        files: [transcriptAttachment(`purge_${guild.id}`, transcript)],
      }),
      recordDeletedMessages(deleted, {
        source: "purge",
        deletedBy: { id: interaction.user.id, tag: interaction.user.tag },
        reason: "/purge",
      }),
    ]);

    logger.info(
      `Purge: ${deleted.length} messages deleted by ${interaction.user.tag} across ${channelCount} channel(s)`,
    );
  },
};

/**
 * Collects up to `amount` matching messages from a channel, newest first,
 * stopping at the 14-day cutoff, the scan cap, or the start of the channel.
 */
async function scanChannel(
  channel: GuildTextBasedChannel,
  amount: number,
  scanCap: number,
  cutoff: number,
  userId: string | undefined,
): Promise<ChannelScan> {
  const found: Message<true>[] = [];
  let scanned = 0;
  let before: string | undefined;

  try {
    while (found.length < amount && scanned < scanCap) {
      const limit = Math.min(FETCH_LIMIT, scanCap - scanned);
      const batch = await channel.messages.fetch({
        limit,
        before,
        cache: false,
      });
      if (batch.size === 0) break;

      for (const msg of batch.values()) {
        scanned++;
        if (msg.createdTimestamp < cutoff) return { found, scanned };
        if (!userId || msg.author.id === userId) found.push(msg);
        if (found.length >= amount) break;
      }

      if (batch.size < limit) break;
      before = batch.lastKey();
    }
  } catch (error) {
    logger.warn(`Purge: could not read channel ${channel.id}:`, error);
  }

  return { found, scanned };
}

export default command;
