import {
  EmbedBuilder,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  DiscordAPIError,
  type Message,
} from "discord.js";
import { BlockedWord, type IBlockedWord } from "../database/models/BlockedWord";
import { FILTER_TIMEOUTS, LOG_CHANNELS, ROLES } from "../config";
import { logger } from "../utils/logger";
import { markBotDeletion } from "./deletionTracker";
import { sendToLogChannel, truncate } from "./logChannel";
import { recordDeletedMessages } from "./messageLog";

const INVITE_REGEX =
  /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/[A-Za-z0-9-]+/i;
const MARKDOWN_HEADER_REGEX = /^#{1,3}\s+/m;

// ---------------------------------------------------------------------------
// Rule cache: avoids a database query for every single message.
// ---------------------------------------------------------------------------

interface CompiledRule {
  ruleName: string;
  pattern: string;
  severity: IBlockedWord["severity"];
  regex: RegExp;
}

const RULE_CACHE_TTL_MS = 5 * 60 * 1000;
const ruleCache = new Map<string, { rules: CompiledRule[]; expiresAt: number }>();

async function getRules(guildId: string): Promise<CompiledRule[]> {
  const cached = ruleCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.rules;

  const docs = await BlockedWord.find({ guildId }).lean();
  const rules: CompiledRule[] = [];
  for (const doc of docs) {
    try {
      rules.push({
        ruleName: doc.ruleName,
        pattern: doc.pattern,
        severity: doc.severity,
        regex: new RegExp(doc.pattern, "i"),
      });
    } catch (error) {
      logger.warn(`Skipping filter rule "${doc.ruleName}" with invalid regex:`, error);
    }
  }

  ruleCache.set(guildId, { rules, expiresAt: Date.now() + RULE_CACHE_TTL_MS });
  return rules;
}

/** Call after adding, changing or deleting a rule. */
export function invalidateFilterRules(guildId: string): void {
  ruleCache.delete(guildId);
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

interface Violation {
  reason: string;
  timeoutMs: number;
}

async function findViolation(
  guildId: string,
  content: string,
): Promise<Violation | null> {
  if (INVITE_REGEX.test(content)) {
    return { reason: "Discord invite link", timeoutMs: FILTER_TIMEOUTS.inviteLink };
  }
  if (MARKDOWN_HEADER_REGEX.test(content)) {
    return {
      reason: "Markdown header",
      timeoutMs: FILTER_TIMEOUTS.markdownHeader,
    };
  }

  for (const rule of await getRules(guildId)) {
    if (rule.regex.test(content)) {
      const critical = rule.severity === "critical";
      return {
        reason: `Rule "${rule.ruleName}" (${rule.severity})`,
        timeoutMs: critical ? FILTER_TIMEOUTS.criticalRule : 0,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Enforcement
// ---------------------------------------------------------------------------

/**
 * Runs the content filter on a guild message (new or edited) and, on a hit,
 * deletes it, applies any timeout, and logs the action.
 */
export async function runFilter(
  message: Message<true>,
  trigger: "sent" | "edited",
): Promise<void> {
  if (message.author.bot || message.system || !message.content) return;

  const member = message.member;
  if (member && ROLES.filterExempt.some((id) => member.roles.cache.has(id))) {
    return;
  }

  const violation = await findViolation(message.guildId, message.content);
  if (!violation) return;

  const deleteResult = await deleteMessage(message);
  const timeoutResult =
    violation.timeoutMs > 0 ? await timeoutAuthor(message, violation) : null;

  const actions = [deleteResult];
  if (timeoutResult) actions.push(timeoutResult);

  const me = message.client.user;
  const embed = new EmbedBuilder()
    .setColor(violation.timeoutMs > 0 ? 0xe74c3c : 0xf1c40f)
    .setTitle(trigger === "edited" ? "Edited Message Filtered" : "Message Filtered")
    .setAuthor({
      name: message.author.tag,
      iconURL: message.author.displayAvatarURL({ size: 64 }),
    })
    .setDescription(truncate(message.content, 4000))
    .addFields(
      { name: "Author", value: `<@${message.author.id}>`, inline: true },
      { name: "Channel", value: `<#${message.channelId}>`, inline: true },
      { name: "Reason", value: violation.reason, inline: false },
      { name: "Action", value: actions.join("\n"), inline: false },
    )
    .setFooter({ text: `User ID: ${message.author.id} • Message ID: ${message.id}` })
    .setTimestamp();

  await Promise.all([
    sendToLogChannel(message.client, LOG_CHANNELS.filter, { embeds: [embed] }),
    recordDeletedMessages([message], {
      source: "filter",
      deletedBy: { id: me.id, tag: me.tag },
      reason: violation.reason,
    }),
  ]);

  logger.info(
    `Filter: ${message.author.tag} in #${message.channelId} - ${violation.reason} - ${actions.join("; ")}`,
  );
}

async function deleteMessage(message: Message<true>): Promise<string> {
  const me = message.guild.members.me;
  const canDelete =
    !!me &&
    message.channel.permissionsFor(me)?.has(PermissionFlagsBits.ManageMessages);
  if (!canDelete) {
    return "⚠️ Not deleted: bot lacks Manage Messages in this channel";
  }

  markBotDeletion([message.id]);
  try {
    await message.delete();
    return "Message deleted";
  } catch (error) {
    if (
      error instanceof DiscordAPIError &&
      error.code === RESTJSONErrorCodes.UnknownMessage
    ) {
      return "Message was already deleted";
    }
    logger.warn(`Failed to delete filtered message ${message.id}:`, error);
    return "⚠️ Failed to delete message";
  }
}

async function timeoutAuthor(
  message: Message<true>,
  violation: Violation,
): Promise<string> {
  const member =
    message.member ??
    (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member) return "⚠️ Timeout skipped: member not found";
  if (!member.moderatable) {
    return "⚠️ Timeout skipped: bot can't moderate this member (permissions or role hierarchy)";
  }

  try {
    await member.timeout(violation.timeoutMs, `Content filter: ${violation.reason}`);
    return `Timed out for ${formatDuration(violation.timeoutMs)}`;
  } catch (error) {
    logger.warn(`Failed to time out ${member.id}:`, error);
    return "⚠️ Failed to apply timeout";
  }
}

function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes % (60 * 24) === 0) {
    const days = minutes / (60 * 24);
    return `${days} day${days === 1 ? "" : "s"}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}
