import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  codeBlock,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  type InteractionEditReplyOptions,
  type MessageComponentInteraction,
} from "discord.js";
import { BlockedWord, type IBlockedWord } from "../../database/models/BlockedWord";
import { invalidateFilterRules } from "../../services/filter";
import { truncate } from "../../services/logChannel";
import { logger } from "../../utils/logger";
import type { BotCommand } from "../types";
import { ensureFilterManager } from "./filterAccess";

// Discord allows at most 25 options in a select menu.
const MAX_SELECT_OPTIONS = 25;
const SESSION_IDLE_MS = 10 * 60 * 1000;

type Severity = IBlockedWord["severity"];
type View = Pick<InteractionEditReplyOptions, "content" | "embeds" | "components">;

interface RuleSummary {
  id: string;
  ruleName: string;
  pattern: string;
  severity: Severity;
  createdBy: string;
}

const ID = {
  select: "filtercfg:select",
  critical: "filtercfg:sev:critical",
  nonCritical: "filtercfg:sev:non-critical",
  delete: "filtercfg:delete",
  confirmDelete: "filtercfg:delete:confirm",
  back: "filtercfg:back",
} as const;

const command: BotCommand = {
  data: new SlashCommandBuilder()
    .setName("filterconfig")
    .setDescription("View, change severity of, or delete filter rules")
    .setContexts(InteractionContextType.Guild),

  async execute(interaction) {
    if (!(await ensureFilterManager(interaction))) return;
    if (!interaction.inCachedGuild()) return;

    const guildId = interaction.guildId;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let rules = await loadRules(guildId);
    if (rules.length === 0) {
      await interaction.editReply("No filter rules are configured for this server.");
      return;
    }

    let selected: RuleSummary | undefined;
    const reply = await interaction.editReply(listView(rules));

    const collector = reply.createMessageComponentCollector({
      filter: (i) => i.user.id === interaction.user.id,
      idle: SESSION_IDLE_MS,
    });

    collector.on("collect", async (i: MessageComponentInteraction) => {
      try {
        if (i.isStringSelectMenu() && i.customId === ID.select) {
          selected = rules.find((r) => r.id === i.values[0]);
          await i.update(selected ? ruleView(selected) : listView(rules, "Rule not found."));
          return;
        }

        if (!i.isButton()) return;

        if (i.customId === ID.back) {
          selected = undefined;
          await i.update(listView(rules));
          return;
        }

        if (!selected) {
          await i.update(listView(rules));
          return;
        }

        if (i.customId === ID.critical || i.customId === ID.nonCritical) {
          const severity: Severity = i.customId === ID.critical ? "critical" : "non-critical";
          await BlockedWord.updateOne({ _id: selected.id, guildId }, { severity });
          invalidateFilterRules(guildId);
          rules = await loadRules(guildId);
          selected = rules.find((r) => r.id === selected!.id);
          logger.info(
            `Filter rule "${selected?.ruleName}" set to ${severity} in ${guildId} by ${i.user.tag}`,
          );
          await i.update(
            selected
              ? ruleView(selected, `✅ Severity changed to **${severity}**.`)
              : listView(rules, "That rule no longer exists."),
          );
          return;
        }

        if (i.customId === ID.delete) {
          await i.update(confirmDeleteView(selected));
          return;
        }

        if (i.customId === ID.confirmDelete) {
          await BlockedWord.deleteOne({ _id: selected.id, guildId });
          invalidateFilterRules(guildId);
          logger.info(
            `Filter rule "${selected.ruleName}" deleted in ${guildId} by ${i.user.tag}`,
          );
          const deletedName = selected.ruleName;
          selected = undefined;
          rules = await loadRules(guildId);
          if (rules.length === 0) {
            await i.update({
              content: `✅ Deleted **${deletedName}**. No filter rules remain.`,
              embeds: [],
              components: [],
            });
            collector.stop("empty");
            return;
          }
          await i.update(listView(rules, `✅ Deleted **${deletedName}**.`));
        }
      } catch (error) {
        logger.error("Error handling /filterconfig interaction:", error);
        const content = "Something went wrong. Please run /filterconfig again.";
        if (i.deferred || i.replied) {
          await i.followUp({ content, flags: MessageFlags.Ephemeral }).catch(() => null);
        } else {
          await i.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => null);
        }
      }
    });

    collector.on("end", async (_collected, reason) => {
      if (reason === "empty") return;
      // Disable the controls once the session expires.
      await interaction.editReply({ components: [] }).catch(() => null);
    });
  },
};

async function loadRules(guildId: string): Promise<RuleSummary[]> {
  const docs = await BlockedWord.find({ guildId }).sort({ ruleName: 1 }).lean();
  return docs.map((d) => ({
    id: String(d._id),
    ruleName: d.ruleName,
    pattern: d.pattern,
    severity: d.severity,
    createdBy: d.createdBy,
  }));
}

function severityLabel(severity: Severity): string {
  return severity === "critical"
    ? "🔴 Critical (delete + 7 day timeout)"
    : "🟡 Non-critical (delete only)";
}

function listView(rules: RuleSummary[], notice?: string): View {
  const lines = rules.map(
    (r, idx) =>
      `**${idx + 1}. ${r.ruleName}** — ${r.severity}\n\`${truncate(r.pattern, 80).replace(/`/g, "'")}\``,
  );

  const embed = new EmbedBuilder()
    .setTitle("Filter Rules")
    .setColor(0x0099ff)
    .setDescription(truncate(lines.join("\n"), 4000))
    .setFooter({
      text:
        rules.length > MAX_SELECT_OPTIONS
          ? `${rules.length} rules — only the first ${MAX_SELECT_OPTIONS} can be selected below`
          : `${rules.length} rule(s)`,
    });

  const select = new StringSelectMenuBuilder()
    .setCustomId(ID.select)
    .setPlaceholder("Select a rule to configure")
    .addOptions(
      rules.slice(0, MAX_SELECT_OPTIONS).map((r) => ({
        label: truncate(r.ruleName, 100),
        value: r.id,
        description: truncate(`${r.severity} · ${r.pattern}`, 100),
      })),
    );

  return {
    content: notice ?? "",
    embeds: [embed],
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)],
  };
}

function ruleView(rule: RuleSummary, notice?: string): View {
  const embed = new EmbedBuilder()
    .setTitle(`Rule: ${truncate(rule.ruleName, 200)}`)
    .setColor(rule.severity === "critical" ? 0xe74c3c : 0xf1c40f)
    .addFields(
      { name: "Pattern", value: codeBlock(truncate(rule.pattern, 1000)) },
      { name: "Severity", value: severityLabel(rule.severity), inline: true },
      { name: "Created by", value: `<@${rule.createdBy}>`, inline: true },
    );

  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ID.critical)
      .setLabel("Make critical")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(rule.severity === "critical"),
    new ButtonBuilder()
      .setCustomId(ID.nonCritical)
      .setLabel("Make non-critical")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(rule.severity === "non-critical"),
    new ButtonBuilder()
      .setCustomId(ID.delete)
      .setLabel("Delete rule")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(ID.back).setLabel("Back").setStyle(ButtonStyle.Secondary),
  );

  return { content: notice ?? "", embeds: [embed], components: [buttons] };
}

function confirmDeleteView(rule: RuleSummary): View {
  const embed = new EmbedBuilder()
    .setTitle("⚠️ Delete this rule?")
    .setColor(0xe74c3c)
    .setDescription(`**${rule.ruleName}**\n${codeBlock(truncate(rule.pattern, 1000))}`);

  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ID.confirmDelete)
      .setLabel("Confirm delete")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(ID.back).setLabel("Cancel").setStyle(ButtonStyle.Secondary),
  );

  return { content: "", embeds: [embed], components: [buttons] };
}

export default command;
