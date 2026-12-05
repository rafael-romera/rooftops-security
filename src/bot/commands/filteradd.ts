import {
  codeBlock,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { BlockedWord } from "../../database/models/BlockedWord";
import { invalidateFilterRules } from "../../services/filter";
import { truncate } from "../../services/logChannel";
import { logger } from "../../utils/logger";
import type { BotCommand } from "../types";
import { ensureFilterManager } from "./filterAccess";

const command: BotCommand = {
  data: new SlashCommandBuilder()
    .setName("filteradd")
    .setDescription("Add a regex filter rule")
    .addStringOption((option) =>
      option
        .setName("rulename")
        .setDescription("Name for this filter rule")
        .setMaxLength(100)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("regex")
        .setDescription("Regular expression to match (case-insensitive)")
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("severity")
        .setDescription("Critical also times the user out for 7 days (default: non-critical)")
        .addChoices(
          { name: "Non-critical (delete only)", value: "non-critical" },
          { name: "Critical (delete + 7 day timeout)", value: "critical" },
        ),
    )
    .setContexts(InteractionContextType.Guild),

  async execute(interaction) {
    if (!(await ensureFilterManager(interaction))) return;
    if (!interaction.inCachedGuild()) return;

    const ruleName = interaction.options.getString("rulename", true).trim();
    const pattern = interaction.options.getString("regex", true);
    const severity =
      (interaction.options.getString("severity") as "critical" | "non-critical" | null) ??
      "non-critical";

    try {
      new RegExp(pattern, "i");
    } catch (error) {
      await interaction.reply({
        content: `Invalid regex: ${error instanceof Error ? error.message : "unknown error"}`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const existing = await BlockedWord.exists({ guildId: interaction.guildId, ruleName });
    if (existing) {
      await interaction.editReply("A rule with that name already exists.");
      return;
    }

    await BlockedWord.create({
      guildId: interaction.guildId,
      ruleName,
      pattern,
      severity,
      createdBy: interaction.user.id,
    });
    invalidateFilterRules(interaction.guildId);

    const embed = new EmbedBuilder()
      .setTitle("✅ Filter Rule Added")
      .setColor(0x2ecc71)
      .addFields(
        { name: "Rule name", value: ruleName, inline: true },
        { name: "Severity", value: severity, inline: true },
        { name: "Pattern", value: codeBlock(truncate(pattern, 1000)) },
      )
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
    logger.info(
      `Filter rule "${ruleName}" (${severity}) added in ${interaction.guildId} by ${interaction.user.tag}`,
    );
  },
};

export default command;
