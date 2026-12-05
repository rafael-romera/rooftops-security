import { MessageFlags, type ChatInputCommandInteraction } from "discord.js";
import { ROLES } from "../../config";

/**
 * Ensures the interaction is in a server and the member has a filter-manager
 * role. Replies with an error and returns false otherwise.
 */
export async function ensureFilterManager(
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  if (!interaction.inCachedGuild()) {
    await interaction.reply({
      content: "This command can only be used in a server.",
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }

  const roles = interaction.member.roles.cache;
  if (!ROLES.filterManagers.some((id) => roles.has(id))) {
    await interaction.reply({
      content: "You need the Head Moderator or Admin role to use this command.",
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }
  return true;
}
