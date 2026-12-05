import { Events } from "discord.js";
import { runFilter } from "../../services/filter";
import { defineEvent } from "../types";

/** Re-runs the content filter on edits so it can't be bypassed by editing. */
export default defineEvent({
  name: Events.MessageUpdate,
  async execute(_client, oldMessage, newMessage) {
    if (!newMessage.inGuild()) return;
    // Embed unfurls etc. also fire updates; only re-check when text changed.
    if (!oldMessage.partial && oldMessage.content === newMessage.content) return;

    const message = newMessage.partial
      ? await newMessage.fetch().catch(() => null)
      : newMessage;
    if (!message?.inGuild()) return;

    await runFilter(message, "edited");
  },
});
