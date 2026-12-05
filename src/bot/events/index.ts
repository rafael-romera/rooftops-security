import type { BotEvent } from "../types";
import ready from "./ready";
import messageCreate from "./messageCreate";
import messageUpdate from "./messageUpdate";
import messageDelete from "./messageDelete";
import messageDeleteBulk from "./messageDeleteBulk";

export const events: BotEvent<any>[] = [
  ready,
  messageCreate,
  messageUpdate,
  messageDelete,
  messageDeleteBulk,
];
