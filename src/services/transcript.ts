import { AttachmentBuilder, type Message, type PartialMessage } from "discord.js";

/** Builds a plain-text transcript of messages, oldest first. */
export function buildTranscript(
  title: string,
  headerLines: string[],
  messages: Iterable<Message | PartialMessage>,
): string {
  const sorted = [...messages].sort(
    (a, b) => (a.createdTimestamp ?? 0) - (b.createdTimestamp ?? 0),
  );
  const rule = "=".repeat(50);
  const lines: string[] = [`=== ${title} ===`, ...headerLines];
  lines.push(`Total messages: ${sorted.length}`, rule, "");

  for (const message of sorted) {
    const time = message.createdTimestamp
      ? new Date(message.createdTimestamp).toISOString()
      : "unknown time";
    const author = message.author
      ? `${message.author.tag} (${message.author.id})`
      : "Unknown author";
    const channelName =
      message.channel && "name" in message.channel
        ? `#${message.channel.name}`
        : `#${message.channelId}`;

    lines.push(`[${time}] ${author} in ${channelName}:`);
    if (message.partial) {
      lines.push("(message was not cached; content unavailable)");
    } else {
      lines.push(message.content || "(no text content)");
    }

    if (message.attachments.size > 0) {
      lines.push("Attachments:");
      for (const attachment of message.attachments.values()) {
        lines.push(
          `  - ${attachment.name} (${formatFileSize(attachment.size)}): ${attachment.url}`,
        );
      }
    }
    if (message.embeds.length > 0) {
      lines.push(`Embeds: ${message.embeds.length}`);
    }
    if (message.stickers.size > 0) {
      lines.push(`Stickers: ${message.stickers.map((s) => s.name).join(", ")}`);
    }
    lines.push("");
  }

  lines.push(rule, "End of transcript");
  return lines.join("\n");
}

export function transcriptAttachment(
  prefix: string,
  transcript: string,
): AttachmentBuilder {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return new AttachmentBuilder(Buffer.from(transcript, "utf8"), {
    name: `${prefix}_${timestamp}.txt`,
  });
}

function formatFileSize(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${Math.round((bytes / 1024 ** i) * 100) / 100} ${units[i]}`;
}
