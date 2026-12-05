/**
 * Static configuration for the bot. Channel and role IDs are specific to the
 * server this bot runs in.
 */

/** Channels the bot posts its logs to. */
export const LOG_CHANNELS = {
  /** Messages deleted by users or moderators (single and bulk deletes). */
  deletedMessages: "1403026519118581863",
  /** /purge summaries and transcripts. */
  purges: "1451999307531157757",
  /** Messages removed by the content filter (and any timeout applied). */
  filter: "1403026519118581863",
} as const;

export const ROLES = {
  /** Members with any of these roles are never checked by the content filter. */
  filterExempt: [
    "1156184281471787068", // Owner
    "1158116870600261712", // Admin
  ],
  /** Members with any of these roles may use /filteradd and /filterconfig. */
  filterManagers: [
    "1389665074444238960", // Head Moderator
    "1158116870600261712", // Admin
  ],
} as const;

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/** Timeout lengths applied by the content filter. */
export const FILTER_TIMEOUTS = {
  inviteLink: 10 * MINUTE,
  markdownHeader: 10 * MINUTE,
  criticalRule: 7 * DAY,
} as const;
