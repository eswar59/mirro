import { describe, expect, it } from "vitest";
import { MAX_COMMENT_LENGTH, newThreadSchema, notificationRecipients, readNotificationsSchema, replySchema } from "../src/comments";

describe("notificationRecipients", () => {
  const allowed = new Set(["ana", "ben", "cy"]);

  it("notifies people mentioned and earlier writers, never the author", () => {
    const recipients = notificationRecipients({ author: "ana", mentioned: ["ana", "ben"], participants: ["ana", "cy"], allowed });
    expect([...recipients]).toEqual([
      ["cy", "reply"],
      ["ben", "mention"],
    ]);
  });

  it("notifies someone once, as a mention, when they are both mentioned and in the thread", () => {
    const recipients = notificationRecipients({ author: "ana", mentioned: ["ben", "ben"], participants: ["ben"], allowed });
    expect([...recipients]).toEqual([["ben", "mention"]]);
  });

  it("ignores people who cannot open the board", () => {
    const recipients = notificationRecipients({ author: "ana", mentioned: ["eve"], participants: ["gone"], allowed });
    expect(recipients.size).toBe(0);
  });
});

describe("comment input", () => {
  it("trims the text, drops repeated mentions and refuses empty or long comments", () => {
    expect(newThreadSchema.parse({ object_id: "o1", body: "  hi @Ben ", mentions: ["b", "b"] })).toEqual({
      object_id: "o1",
      body: "hi @Ben",
      mentions: ["b"],
    });
    expect(replySchema.parse({ body: "ok" })).toEqual({ body: "ok", mentions: [] });
    expect(replySchema.safeParse({ body: "   " }).success).toBe(false);
    expect(replySchema.safeParse({ body: "x".repeat(MAX_COMMENT_LENGTH + 1) }).success).toBe(false);
    expect(replySchema.safeParse({ body: "x", mentions: Array.from({ length: 21 }, (_, i) => `u${i}`) }).success).toBe(false);
    expect(newThreadSchema.safeParse({ body: "no object" }).success).toBe(false);
  });

  it("marks either some notifications or all of them as read", () => {
    expect(readNotificationsSchema.parse({ all: true })).toEqual({ all: true });
    expect(readNotificationsSchema.parse({ ids: ["n1"] })).toEqual({ ids: ["n1"] });
    expect(readNotificationsSchema.safeParse({ all: false }).success).toBe(false);
    expect(readNotificationsSchema.safeParse({ ids: [] }).success).toBe(false);
  });
});
