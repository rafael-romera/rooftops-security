# Rooftops Security Bot

A focused Discord moderation bot (TypeScript, discord.js v14, MongoDB for filter rules) with three features:

1. **Deleted message logging**: every deleted message is posted to a log channel with its content, author, channel, attachments, and who deleted it (from the audit log). Logs live only in the Discord log channels; message content is not stored in the database. Bulk deletions by other bots are logged with a transcript file.
2. **Purge**: `/purge` deletes messages of any age (optionally only from one user, in one channel or across the whole server) and posts a summary plus a full transcript to the purge log channel.
3. **Content filter**: new and edited messages are checked for Discord invite links, markdown headers, and custom regex rules. Matches are deleted (and, for invites, headers and critical rules, the author is timed out) and logged to the filter log channel.

## Commands

| Command | Who | Description |
| --- | --- | --- |
| `/purge amount [user] [channel]` | Manage Messages | Delete up to 1000 messages. With `user` and no `channel`, searches every channel. Messages older than 14 days can't be bulk-deleted, so they're deleted one at a time; large purges of old messages can take several minutes (progress is shown in the reply). |
| `/filteradd rulename regex [severity]` | Head Moderator / Admin | Add a case-insensitive regex rule. `critical` = delete + 7 day timeout, `non-critical` = delete only. |
| `/filterconfig` | Head Moderator / Admin | Browse rules, change severity, or delete them. |

## Configuration

Channel and role IDs live in [`src/config.ts`](src/config.ts). Environment variables (`.env`):

| Variable | Required | Description |
| --- | --- | --- |
| `TOKEN` | yes | Bot token |
| `CLIENT_ID` | yes | Application ID |
| `MONGODB_URI` | yes | MongoDB connection string |
| `GUILD_ID` | no | Deploy commands to this guild only (instant) instead of globally |
| `PORT` | no | Port for the `/health` endpoint (default 3000) |
| `LOG_LEVEL` | no | Winston log level (default `info`) |

### Discord setup

- **Gateway intents:** Guilds, Guild Messages and **Message Content**. Message Content must be enabled in the Developer Portal (Bot → Privileged Gateway Intents); the filter, deleted-message content and purge transcripts all depend on it. No other privileged intents are needed.
- **Bot permissions:** View Channels, Read Message History, Send Messages, Embed Links, Attach Files, Manage Messages, Moderate Members (filter timeouts), View Audit Log ("deleted by" info).

## Running

```bash
npm install
npm run dev        # development (auto-restart)
npm run build && npm start   # production
```

Slash commands are deployed automatically on startup. `npm run deploy-commands` deploys them without starting the bot; `npm run clear-commands` removes all of them.

## Limitations

- Messages sent before the bot started (or evicted from cache) are logged on deletion without content or author, because Discord only sends their IDs.
- Discord doesn't record self-deletions in the audit log, so those show as "Author (or unknown)".
- Attachments of deleted messages are removed from Discord's CDN shortly after deletion, so image previews in the log may not load.
