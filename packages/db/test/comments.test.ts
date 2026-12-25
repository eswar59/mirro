import type { Role } from "@mirro/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Db,
  addReply,
  createAccount,
  createEvalBoard,
  createShareLink,
  createThread,
  listBoardPeople,
  listNotifications,
  listThreads,
  markNotificationsRead,
  redeemShareLink,
  schema,
  setThreadResolved,
} from "../src";
import { createTestDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;
let boardId: string;
let ids: Record<Role, string>;
let n = 0;
const outsider = async () =>
  (await createAccount(db, { name: "Eve", email: `eve${++n}@x.io`, passwordHash: "h" })).userId;
const start = (authorId: string, body: string, mentions: string[] = []) =>
  createThread(db, { boardId, objectId: "obj-1", authorId, body, mentions });
const reply = (threadId: string, authorId: string, body: string, mentions: string[] = []) =>
  addReply(db, { boardId, threadId, authorId, body, mentions });
const notified = async (userId: string) => (await listNotifications(db, userId)).items;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());
beforeEach(async () => {
  ({ boardId, userIds: ids } = await createEvalBoard(db));
});

describe("people on a board", () => {
  it("lists workspace members and people who joined by link, with the board role winning", async () => {
    const guest = await outsider();
    const link = await createShareLink(db, boardId, "commenter", ids.owner);
    await redeemShareLink(db, link.token, guest);
    const people = await listBoardPeople(db, boardId);
    expect(people.map((p) => [p.name, p.role])).toEqual([
      ["Commenter", "commenter"],
      ["Editor", "editor"],
      ["Eve", "commenter"],
      ["Owner", "owner"],
      ["Viewer", "viewer"],
    ]);
    expect(await listBoardPeople(db, "no-such-board")).toEqual([]);
  });
});

describe("threads", () => {
  it("keeps a thread with its comments in order, and resolving and replying change its state", async () => {
    const { threadId } = await start(ids.commenter, "Is this right?");
    await reply(threadId, ids.editor, "Yes");
    expect(await setThreadResolved(db, boardId, threadId, ids.editor, true)).toBe(true);

    let [thread] = await listThreads(db, boardId);
    expect(thread).toMatchObject({ id: threadId, objectId: "obj-1", resolvedBy: "Editor" });
    expect(thread!.comments.map((c) => [c.authorName, c.body])).toEqual([
      ["Commenter", "Is this right?"],
      ["Editor", "Yes"],
    ]);

    // A reply reopens it.
    await reply(threadId, ids.commenter, "One more thing");
    [thread] = await listThreads(db, boardId);
    expect(thread).toMatchObject({ resolvedAt: null, resolvedBy: null });
  });

  it("refuses replies and resolving through another board", async () => {
    const { threadId } = await start(ids.commenter, "Hi");
    const other = await createEvalBoard(db);
    expect(await addReply(db, { boardId: other.boardId, threadId, authorId: other.userIds.editor, body: "x", mentions: [] })).toBeNull();
    expect(await setThreadResolved(db, other.boardId, threadId, other.userIds.editor, true)).toBe(false);
    expect((await listThreads(db, boardId))[0]!.comments).toHaveLength(1);
  });
});

describe("mentions and notifications", () => {
  it("a mention notifies once, never yourself", async () => {
    const posted = await start(ids.commenter, "@Editor @Editor and me @Commenter", [ids.editor, ids.commenter]);
    expect(posted.notified).toEqual([ids.editor]);
    expect(await notified(ids.commenter)).toEqual([]);
    const items = await notified(ids.editor);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "mention", actor: "Commenter", boardId, threadId: posted.threadId, readAt: null });
    expect((await listThreads(db, boardId))[0]!.comments[0]!.mentions.sort()).toEqual([ids.commenter, ids.editor].sort());
  });

  it("mentioning someone without access does nothing", async () => {
    const eve = await outsider();
    const posted = await start(ids.editor, "@Eve look", [eve, "not-a-user"]);
    expect(posted.notified).toEqual([]);
    expect(await notified(eve)).toEqual([]);
    expect((await listThreads(db, boardId))[0]!.comments[0]!.mentions).toEqual([]);
  });

  it("a reply notifies the earlier writers, and a mention there counts once", async () => {
    const { threadId } = await start(ids.commenter, "Question");
    await reply(threadId, ids.owner, "Answer");
    const posted = await reply(threadId, ids.editor, "@Owner agreed", [ids.owner]);
    expect(posted!.notified.sort()).toEqual([ids.commenter, ids.owner].sort());
    expect((await notified(ids.commenter)).map((i) => i.kind)).toEqual(["reply", "reply"]);
    expect((await notified(ids.owner)).map((i) => i.kind)).toEqual(["mention"]);
    expect(await notified(ids.editor)).toEqual([]);
  });

  it("does not notify someone who lost access", async () => {
    const { threadId } = await start(ids.commenter, "Question");
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, ids.commenter));
    const posted = await reply(threadId, ids.editor, "hello");
    expect(posted!.notified).toEqual([]);
  });

  it("counts unread notifications and marks only your own as read", async () => {
    await start(ids.owner, "@Editor one", [ids.editor]);
    await start(ids.owner, "@Editor two", [ids.editor]);
    await start(ids.owner, "@Commenter three", [ids.commenter]);
    const { unread, items } = await listNotifications(db, ids.editor);
    expect(unread).toBe(2);
    expect(items.map((i) => i.body)).toEqual(["@Editor two", "@Editor one"]);

    const commenterItem = (await notified(ids.commenter))[0]!;
    expect(await markNotificationsRead(db, ids.editor, [items[0]!.id, commenterItem.id])).toBe(1);
    expect((await listNotifications(db, ids.editor)).unread).toBe(1);
    expect((await listNotifications(db, ids.commenter)).unread).toBe(1);
    expect(await markNotificationsRead(db, ids.editor)).toBe(1);
    expect((await listNotifications(db, ids.editor)).unread).toBe(0);
  });
});
