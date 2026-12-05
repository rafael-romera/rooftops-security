import type { BotCommand } from "../types";
import purge from "./purge";
import filteradd from "./filteradd";
import filterconfig from "./filterconfig";

export const commands: BotCommand[] = [purge, filteradd, filterconfig];
