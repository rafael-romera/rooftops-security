import http from "node:http";
import type { Client } from "discord.js";
import { logger } from "./utils/logger";

/**
 * Minimal HTTP health endpoint so hosts that expect a bound port (e.g. a
 * Render web service) keep the bot alive. GET /health reports bot status.
 */
export function startHealthServer(client: Client): http.Server {
  const port = Number(process.env.PORT) || 3000;

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", botOnline: client.isReady() }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  // The endpoint is optional: a busy port must not take the bot down with it.
  server.on("error", (error) =>
    logger.warn(`Health endpoint disabled (port ${port}):`, error.message),
  );
  server.listen(port, () => logger.info(`Health endpoint listening on port ${port}`));
  return server;
}
