import { type NotificationKind, type Role, notificationRecipients } from "@mirro/shared";
import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "./client";
import { boardMembers, boards, commentThreads, comments, notifications, users, workspaceMembers } from "./schema";

export interface Person {
  userId: string;
  name: string;
  role: Role;
}

export interface CommentView {
  id: string;
  authorId: string | null;
  authorName: string | null;
  aiJobId: string | null;
  body: string;
  mentions: string[];
  createdAt: Date;
}

export interface ThreadView {
  id: string;
  objectId: string;
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  comments: CommentView[];
}

export interface NewComment {
  boardId: string;
  authorId: string;
  body: string;
  mentions: string[];
}

/** What a new comment did: its ids, and who was notified. */
export interface Posted {
  threadId: string;
  commentId: string;
  notified: string[];
}

/** Everyone who can open the board, with the same rule as getBoardAccess: a board role beats a workspace role. */
export async function listBoardPeople(db: Db, boardId: string): Promise<Person[]> {
  const [board] = await db.select({ workspaceId: boards.workspaceId }).from(boards).where(eq(boards.id, boardId));
  if (!board) return [];
  const fromWorkspace = await db
    .select({ userId: users.id, name: users.name, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, board.workspaceId));
  const fromBoard = await db
    .select({ userId: users.id, name: users.name, role: boardMembers.role })
    .from(boardMembers)
    .innerJoin(users, eq(users.id, boardMembers.userId))
    .where(eq(boardMembers.boardId, boardId));
  const people = new Map<string, Person>();
  for (const person of [...fromWorkspace, ...fromBoard]) people.set(person.userId, person);
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function listThreads(db: Db, boardId: string): Promise<ThreadView[]> {
  const resolver = alias(users, "resolver");
  const threads = await db
    .select({
      id: commentThreads.id,
      objectId: commentThreads.objectId,
      createdAt: commentThreads.createdAt,
      resolvedAt: commentThreads.resolvedAt,
      resolvedBy: resolver.name,
    })
    .from(commentThreads)
    .leftJoin(resolver, eq(resolver.id, commentThreads.resolvedBy))
    .where(eq(commentThreads.boardId, boardId))
    .orderBy(asc(commentThreads.createdAt));
  const rows = await db
    .select({
      id: comments.id,
      threadId: comments.threadId,
      authorId: comments.authorId,
      authorName: users.name,
      aiJobId: comments.aiJobId,
      body: comments.body,
      mentions: comments.mentions,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .innerJoin(commentThreads, eq(commentThreads.id, comments.threadId))
    .leftJoin(users, eq(users.id, comments.authorId))
    .where(eq(commentThreads.boardId, boardId))
    .orderBy(asc(comments.createdAt));

  const byThread = new Map<string, ThreadView>(threads.map((t) => [t.id, { ...t, comments: [] }]));
  for (const { threadId, ...comment } of rows) byThread.get(threadId)?.comments.push(comment);
  return [...byThread.values()];
}

/** A new thread on an object, with its first comment. */
export async function createThread(db: Db, input: NewComment & { objectId: string }): Promise<Posted> {
  return db.transaction(async (tx) => {
    const [thread] = await tx
      .insert(commentThreads)
      .values({ boardId: input.boardId, objectId: input.objectId })
      .returning({ id: commentThreads.id });
    return addComment(tx, thread!.id, input, []);
  });
}

/** A reply. It reopens a resolved thread. Null if the thread is not on this board. */
export async function addReply(db: Db, input: NewComment & { threadId: string }): Promise<Posted | null> {
  return db.transaction(async (tx) => {
    const [thread] = await tx
      .update(commentThreads)
      .set({ resolvedAt: null, resolvedBy: null })
      .where(and(eq(commentThreads.id, input.threadId), eq(commentThreads.boardId, input.boardId)))
      .returning({ id: commentThreads.id });
    if (!thread) return null;
    const earlier = await tx
      .selectDistinct({ authorId: comments.authorId })
      .from(comments)
      .where(eq(comments.threadId, thread.id));
    const participants = earlier.flatMap((c) => (c.authorId ? [c.authorId] : []));
    return addComment(tx, thread.id, input, participants);
  });
}

/**
 * Saves the comment and its notifications. Mentions of people who cannot open
 * the board are dropped here, so they are neither stored nor notified.
 */
async function addComment(db: Db, threadId: string, input: NewComment, participants: string[]): Promise<Posted> {
  const allowed = new Set((await listBoardPeople(db, input.boardId)).map((p) => p.userId));
  const mentions = input.mentions.filter((id) => allowed.has(id));
  const [comment] = await db
    .insert(comments)
    .values({ threadId, authorId: input.authorId, body: input.body, mentions })
    .returning({ id: comments.id });
  const recipients = notificationRecipients({ author: input.authorId, mentioned: mentions, participants, allowed });
  if (recipients.size > 0) {
    await db
      .insert(notifications)
      .values(
        [...recipients].map(([userId, kind]) => ({ userId, kind, boardId: input.boardId, commentId: comment!.id })),
      )
      .onConflictDoNothing();
  }
  return { threadId, commentId: comment!.id, notified: [...recipients.keys()] };
}

export async function setThreadResolved(
  db: Db,
  boardId: string,
  threadId: string,
  userId: string,
  resolved: boolean,
): Promise<boolean> {
  const rows = await db
    .update(commentThreads)
    .set(resolved ? { resolvedAt: new Date(), resolvedBy: userId } : { resolvedAt: null, resolvedBy: null })
    .where(and(eq(commentThreads.id, threadId), eq(commentThreads.boardId, boardId)))
    .returning({ id: commentThreads.id });
  return rows.length > 0;
}

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  createdAt: Date;
  readAt: Date | null;
  boardId: string;
  boardTitle: string;
  threadId: string;
  objectId: string;
  actor: string | null;
  body: string;
}

/** The newest notifications of a person, and how many are unread in all. */
export async function listNotifications(
  db: Db,
  userId: string,
  limit = 50,
): Promise<{ unread: number; items: NotificationView[] }> {
  const items = await db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      createdAt: notifications.createdAt,
      readAt: notifications.readAt,
      boardId: notifications.boardId,
      boardTitle: boards.title,
      threadId: comments.threadId,
      objectId: commentThreads.objectId,
      actor: users.name,
      body: comments.body,
    })
    .from(notifications)
    .innerJoin(comments, eq(comments.id, notifications.commentId))
    .innerJoin(commentThreads, eq(commentThreads.id, comments.threadId))
    .innerJoin(boards, eq(boards.id, notifications.boardId))
    .leftJoin(users, eq(users.id, comments.authorId))
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
  return { unread: await unreadCount(db, userId), items };
}

export async function unreadCount(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

/** Marks these notifications, or all of them, as read. Only the person's own. */
export async function markNotificationsRead(db: Db, userId: string, ids?: string[]): Promise<number> {
  const rows = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.userId, userId),
        isNull(notifications.readAt),
        ids ? inArray(notifications.id, ids) : undefined,
      ),
    )
    .returning({ id: notifications.id });
  return rows.length;
}
