import { Events } from "discord.js";
import { primeAuditLogCache } from "../../services/auditLog";
import { logger } from "../../utils/logger";
import { defineEvent } from "../types";

export default defineEvent({
  name: Events.ClientReady,
  once: true,
  async execute(client, readyClient) {
    logger.info(`Logged in as ${readyClient.user.tag}`);
    logger.info(`Loaded ${client.commands.size} commands`);
    await Promise.all(readyClient.guilds.cache.map((g) => primeAuditLogCache(g)));
  },
});
