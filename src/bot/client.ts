import {
  Client,
  Collection,
  DiscordAPIError,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  RESTJSONErrorCodes,
  Routes,
} from "discord.js";
import { logger } from "../utils/logger";
import { commands } from "./commands";
import { events } from "./events";
import type { BotCommand } from "./types";

/** Permissions the bot needs for logging, purge and the filter. */
const INVITE_PERMISSIONS = new PermissionsBitField([
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.ViewAuditLog,
]).bitfield.toString();

export class BotClient extends Client {
  public readonly commands = new Collection<string, BotCommand>();

  constructor() {
    super({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        // Privileged, but required: without it message content is empty, so
        // the filter can't match anything and deleted-message logs and purge
        // transcripts would have no text.
        GatewayIntentBits.MessageContent,
      ],
      // Lets messageDelete/messageUpdate fire for messages that aren't cached
      // (e.g. sent before the bot started) instead of being silently dropped.
      partials: [Partials.Message],
    });

    for (const command of commands) {
      this.commands.set(command.data.name, command);
    }

    this.registerEvents();
  }

  private registerEvents(): void {
    // Without these, a rejected async listener is re-emitted as an "error"
    // event and, with no handler, crashes the whole process.
    this.on(Events.Error, (error) => logger.error("Discord client error:", error));
    this.on(Events.ShardError, (error) =>
      logger.error("WebSocket shard error:", error),
    );

    for (const event of events) {
      const listener = async (...args: unknown[]) => {
        try {
          await (event.execute as (...a: unknown[]) => unknown)(this, ...args);
        } catch (error) {
          logger.error(`Error in ${event.name} handler:`, error);
        }
      };
      if (event.once) this.once(event.name, listener);
      else this.on(event.name, listener);
    }

    this.on(Events.InteractionCreate, async (interaction) => {
      if (!interaction.isChatInputCommand()) return;

      const command = this.commands.get(interaction.commandName);
      if (!command) {
        logger.warn(`Unknown command: ${interaction.commandName}`);
        return;
      }

      try {
        await command.execute(interaction);
      } catch (error) {
        logger.error(`Error executing /${interaction.commandName}:`, error);
        // Best-effort notice; must never throw out of the listener.
        try {
          const content = "There was an error executing this command!";
          if (interaction.deferred) {
            await interaction.editReply({ content });
          } else if (interaction.replied) {
            await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
          } else {
            await interaction.reply({ content, flags: MessageFlags.Ephemeral });
          }
        } catch (notifyError) {
          logger.warn(
            `Could not notify user of error for /${interaction.commandName}:`,
            notifyError,
          );
        }
      }
    });
  }

  /** Registers slash commands with Discord, replacing any previous set. */
  public async deployCommands(): Promise<void> {
    const token = process.env.TOKEN;
    const clientId = process.env.CLIENT_ID;
    const guildId = process.env.GUILD_ID;

    if (!token || !clientId) {
      throw new Error("TOKEN and CLIENT_ID environment variables are required");
    }

    const body = this.commands.map((cmd) => cmd.data.toJSON());
    const rest = new REST({ version: "10" }).setToken(token);

    if (guildId) {
      try {
        await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
      } catch (error) {
        if (
          error instanceof DiscordAPIError &&
          error.code === RESTJSONErrorCodes.MissingAccess
        ) {
          throw new Error(
            `Can't register commands in guild ${guildId}: the bot isn't in that server ` +
              `or was invited without the "applications.commands" scope. Invite it with ` +
              `https://discord.com/oauth2/authorize?client_id=${clientId}&scope=bot+applications.commands&permissions=${INVITE_PERMISSIONS}`,
          );
        }
        throw error;
      }
      logger.info(`Deployed ${body.length} commands to guild ${guildId}`);
    } else {
      await rest.put(Routes.applicationCommands(clientId), { body });
      logger.info(
        `Deployed ${body.length} global commands (may take up to 1 hour to appear)`,
      );
    }
  }
}
