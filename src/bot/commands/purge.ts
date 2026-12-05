import {
  ChannelType,
  DiscordAPIError,
  RESTJSONErrorCodes,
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

// Discord only bulk-deletes messages younger than 14 days; older ones have to
// be deleted one at a time (slow, heavily rate-limited). A one-minute margin
// keeps messages right at the boundary out of the bulk request.
const BULK_DELETE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000 - 60 * 1000;
const BULK_DELETE_MAX = 100;
const FETCH_LIMIT = 100;
const PROGRESS_INTERVAL_MS = 5_000;
// Interaction tokens expire after 15 minutes; stop editing the reply before then.
const INTERACTION_EDIT_WINDOW_MS = 14 * 60 * 1000;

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
    .setDescription("Delete messages (ones older than 14 days are deleted one by one, which is slower)")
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

    const startedAt = Date.now();
    // With a user filter not every message matches, so scan further (bounded).
    const scanCap = user ? Math.min(amount * 10, 1000) : amount;
    const scans = await Promise.all(
      usable.map((ch) => scanChannel(ch, amount, scanCap, user?.id)),
    );

    const toDelete = scans
      .flatMap((s) => s.found)
      .sort((a, b) => b.createdTimestamp - a.createdTimestamp)
      .slice(0, amount);
    const scanned = scans.reduce((n, s) => n + s.scanned, 0);

    if (toDelete.length === 0) {
      await interaction.editReply(
        user
          ? `No messages from ${user} found in the last ${scanned} message(s) scanned.`
          : "No messages found to delete.",
      );
      return;
    }

    // Group per channel.
    const byChannel = new Map<string, Message<true>[]>();
    for (const msg of toDelete) {
      const list = byChannel.get(msg.channelId) ?? [];
      list.push(msg);
      byChannel.set(msg.channelId, list);
    }

    const bulkCutoff = Date.now() - BULK_DELETE_MAX_AGE_MS;
    const oldCount = toDelete.filter((m) => m.createdTimestamp < bulkCutoff).length;

    // Progress updates matter when old messages have to go one by one.
    const deleted: Message<true>[] = [];
    const editReply = async (content: string) => {
      if (Date.now() - startedAt > INTERACTION_EDIT_WINDOW_MS) return;
      await interaction.editReply(content).catch(() => null);
    };
    if (oldCount > 0) {
      await editReply(
        `⏳ Deleting ${toDelete.length} message(s). ${oldCount} are older than 14 days and must be deleted one by one, so this may take a while…`,
      );
    }
    const progress = setInterval(() => {
      void editReply(`⏳ Deleted ${deleted.length} / ${toDelete.length} message(s)…`);
    }, PROGRESS_INTERVAL_MS);

    // Channels run in parallel (separate rate limits); each is sequential.
    const failedChannels: string[] = [];
    try {
      await Promise.all(
        [...byChannel.entries()].map(async ([channelId, msgs]) => {
          const failed = await purgeChannel(msgs, bulkCutoff, deleted);
          if (failed) failedChannels.push(channelId);
        }),
      );
    } finally {
      clearInterval(progress);
    }

    const channelCount = new Set(deleted.map((m) => m.channelId)).size;
    let reply = `✅ Deleted ${deleted.length} message(s) across ${channelCount} channel(s).`;
    if (failedChannels.length > 0) {
      reply += `\n⚠️ Some deletions failed in: ${failedChannels.map((id) => `<#${id}>`).join(", ")}`;
    }
    await editReply(reply);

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
        {
          name: "Older than 14 days",
          value: deleted.filter((m) => m.createdTimestamp < bulkCutoff).length.toString(),
          inline: true,
        },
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
 * Deletes one channel's messages: recent ones in bulk (100 per request), older
 * ones individually. Successfully deleted messages are pushed to `deleted`.
 * Returns true if anything failed.
 */
async function purgeChannel(
  msgs: Message<true>[],
  bulkCutoff: number,
  deleted: Message<true>[],
): Promise<boolean> {
  const channel = msgs[0].channel;
  const recent = msgs.filter((m) => m.createdTimestamp >= bulkCutoff);
  const old = msgs.filter((m) => m.createdTimestamp < bulkCutoff);
  let failed = false;

  for (let i = 0; i < recent.length; i += BULK_DELETE_MAX) {
    const chunk = recent.slice(i, i + BULK_DELETE_MAX);
    // Mark right before deleting: the tracker entries expire after a minute
    // and old-message purges can run much longer than that.
    markBotDeletion(chunk.map((m) => m.id));
    try {
      if (chunk.length === 1) {
        await channel.messages.delete(chunk[0].id);
        deleted.push(chunk[0]);
      } else {
        const result = await channel.bulkDelete(chunk, true);
        deleted.push(...chunk.filter((m) => result.has(m.id)));
      }
    } catch (error) {
      logger.warn(`Purge: bulk delete failed in ${channel.id}:`, error);
      failed = true;
    }
  }

  // discord.js queues these and waits out rate limits automatically.
  for (const msg of old) {
    markBotDeletion([msg.id]);
    try {
      await channel.messages.delete(msg.id);
      deleted.push(msg);
    } catch (error) {
      if (
        error instanceof DiscordAPIError &&
        error.code === RESTJSONErrorCodes.UnknownMessage
      ) {
        continue; // Already gone.
      }
      logger.warn(`Purge: failed to delete ${msg.id} in ${channel.id}:`, error);
      failed = true;
    }
  }

  return failed;
}

/**
 * Collects up to `amount` matching messages from a channel, newest first,
 * stopping at the scan cap or the start of the channel.
 */
async function scanChannel(
  channel: GuildTextBasedChannel,
  amount: number,
  scanCap: number,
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
