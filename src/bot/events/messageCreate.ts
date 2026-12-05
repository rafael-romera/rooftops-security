import { Events } from "discord.js";
import { runFilter } from "../../services/filter";
import { defineEvent } from "../types";

export default defineEvent({
  name: Events.MessageCreate,
  async execute(_client, message) {
    if (!message.inGuild()) return;
    await runFilter(message, "sent");
  },
});
