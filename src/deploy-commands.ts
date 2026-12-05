import dotenv from "dotenv";
dotenv.config();

import { BotClient } from "./bot/client";
import { logger } from "./utils/logger";

// Registers slash commands without starting the bot.
new BotClient()
  .deployCommands()
  .then(() => process.exit(0))
  .catch((error) => {
    logger.error("Failed to deploy commands:", error);
    process.exit(1);
  });
