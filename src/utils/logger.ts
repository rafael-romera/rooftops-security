import util from "node:util";
import winston from "winston";

const SPLAT = Symbol.for("splat");

// Appends extra arguments (e.g. the error in `logger.error("msg:", error)`) to
// the line, including stack traces. Without this they are silently dropped.
const line = winston.format.printf((info) => {
  const extras = ((info[SPLAT] as unknown[] | undefined) ?? [])
    .map((arg) =>
      arg instanceof Error
        ? arg.stack ?? arg.message
        : typeof arg === "string"
          ? arg
          : util.inspect(arg, { depth: 3 }),
    )
    .join(" ");
  return `${info.timestamp} ${info.level}: ${info.message}${extras ? ` ${extras}` : ""}`;
});

const timestamp = winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" });

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || "info",
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(timestamp, winston.format.colorize(), line),
    }),
    new winston.transports.File({
      filename: "logs/error.log",
      level: "error",
      format: winston.format.combine(timestamp, line),
    }),
    new winston.transports.File({
      filename: "logs/all.log",
      format: winston.format.combine(timestamp, line),
    }),
  ],
});
