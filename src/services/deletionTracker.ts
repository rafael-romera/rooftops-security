/**
 * Tracks messages the bot itself is about to delete (filter hits, /purge) so
 * the generic deleted-message logger can skip them. Those deletions already
 * get their own, more specific log entry.
 */
const TTL_MS = 60_000;
const pending = new Map<string, number>();

export function markBotDeletion(messageIds: Iterable<string>): void {
  const expiresAt = Date.now() + TTL_MS;
  for (const id of messageIds) pending.set(id, expiresAt);
  prune();
}

/** Returns true (once) if the bot deleted this message itself. */
export function consumeBotDeletion(messageId: string): boolean {
  const expiresAt = pending.get(messageId);
  if (expiresAt === undefined) return false;
  pending.delete(messageId);
  return expiresAt > Date.now();
}

function prune(): void {
  if (pending.size < 2000) return;
  const now = Date.now();
  for (const [id, expiresAt] of pending) {
    if (expiresAt <= now) pending.delete(id);
  }
}
