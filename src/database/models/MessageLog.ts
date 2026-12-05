import mongoose, { Schema, Document } from "mongoose";

/** How a logged message came to be deleted. */
export type DeletionSource =
  | "author" // deleted by its author, or deleter unknown
  | "moderator" // deleted by someone else (from the audit log)
  | "filter" // removed by the content filter
  | "purge" // removed by /purge
  | "bulk"; // bulk-deleted by something other than /purge

export interface IMessageLog extends Document {
  guildId: string;
  channelId: string;
  messageId: string;
  authorId?: string;
  authorTag?: string;
  content?: string;
  attachments: string[];
  action: "deleted";
  source: DeletionSource;
  reason?: string;
  actionBy?: string; // ID of who deleted it
  actionByTag?: string; // Tag of who deleted it
  createdAt: Date;
  updatedAt: Date;
}

const messageLogSchema = new Schema<IMessageLog>(
  {
    guildId: { type: String, required: true, index: true },
    channelId: { type: String, required: true, index: true },
    messageId: { type: String, required: true, unique: true },
    // Optional: uncached (partial) deletions have no author or content, and
    // attachment-only messages have empty content.
    authorId: { type: String },
    authorTag: { type: String },
    content: { type: String },
    attachments: { type: [String], default: [] },
    action: { type: String, enum: ["deleted"], default: "deleted" },
    source: {
      type: String,
      enum: ["author", "moderator", "filter", "purge", "bulk"],
      required: true,
    },
    reason: { type: String },
    actionBy: { type: String },
    actionByTag: { type: String },
  },
  { timestamps: true },
);

export const MessageLog = mongoose.model<IMessageLog>(
  "MessageLog",
  messageLogSchema,
);
