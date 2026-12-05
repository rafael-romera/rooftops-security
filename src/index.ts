import dotenv from "dotenv";
dotenv.config();

import { BotClient } from "./bot/client";
import { connectDatabase, disconnectDatabase } from "./database/connection";
import { startHealthServer } from "./health";
import { logger } from "./utils/logger";

async function main(): Promise<void> {
  const token = process.env.TOKEN;
  if (!token) throw new Error("TOKEN environment variable is required");

  await connectDatabase();

  const bot = new BotClient();
  await bot.deployCommands();
  await bot.login(token);

  startHealthServer(bot);

  const shutdown = async (signal: string) => {
    logger.info(`${signal} received, shutting down...`);
    await bot.destroy().catch(() => null);
    await disconnectDatabase().catch(() => null);
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

process.on("unhandledRejection", (error) => {
  logger.error("Unhandled promise rejection:", error);
});

main().catch(async (error) => {
  logger.error("Fatal error during startup:", error);
  // Close the DB connection and let Node exit on its own: calling
  // process.exit() with sockets still closing triggers a libuv assertion
  // crash on Windows.
  await disconnectDatabase().catch(() => null);
  process.exitCode = 1;
});
