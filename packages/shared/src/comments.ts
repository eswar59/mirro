import { z } from "zod";

export const MAX_COMMENT_LENGTH = 2000;
export const MAX_MENTIONS = 20;
export const NOTIFICATION_KINDS = ["mention", "reply"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

const body = z.string().trim().min(1).max(MAX_COMMENT_LENGTH);
/** User ids picked from the @ list. Repeats are dropped. */
const mentions = z
  .array(z.string().min(1).max(100))
  .max(MAX_MENTIONS)
  .default([])
  .transform((ids) => [...new Set(ids)]);

export const newThreadSchema = z.object({ object_id: z.string().min(1).max(100), body, mentions });
export const replySchema = z.object({ body, mentions });
export const resolveSchema = z.object({ resolved: z.boolean() });
export const readNotificationsSchema = z.union([
  z.object({ all: z.literal(true) }),
  z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(200) }),
]);

/**
 * Who hears about a new comment, and why. People mentioned, and people who
 * wrote earlier in the thread, as long as they can still open the board.
 * Never the author. A mention wins over a reply, so nobody hears twice.
 */
export function notificationRecipients({
  author,
  mentioned,
  participants,
  allowed,
}: {
  author: string;
  mentioned: Iterable<string>;
  participants: Iterable<string>;
  allowed: ReadonlySet<string>;
}): Map<string, NotificationKind> {
  const recipients = new Map<string, NotificationKind>();
  for (const id of participants) if (id !== author && allowed.has(id)) recipients.set(id, "reply");
  for (const id of mentioned) if (id !== author && allowed.has(id)) recipients.set(id, "mention");
  return recipients;
}
