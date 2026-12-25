import { type Access, AccessError, bearerToken, requireAccess, verifyToken } from "@mirro/auth";
import {
  type NotificationView,
  type ThreadView,
  addReply,
  createThread,
  listBoardPeople,
  listNotifications,
  listThreads,
  markNotificationsRead,
  setThreadResolved,
  unreadCount,
} from "@mirro/db";
import {
  type Permission,
  newThreadSchema,
  readNotificationsSchema,
  replySchema,
  resolveSchema,
} from "@mirro/shared";
import type { ApiDeps } from "./api";
import { problem, readBody } from "./http";

const SYNC_TIMEOUT_MS = 5_000;
const NO_STORE = { headers: { "cache-control": "no-store" } };

/**
 * Comment threads, mentions and notifications. Like the board API, it takes
 * only a Bearer token, never the cookie, so another site cannot post as you.
 */
export function createCommentsApi(deps: ApiDeps) {
  const { db, authSecret } = deps;
  const token = (request: Request) => bearerToken(request.headers.get("authorization"));

  async function onBoard(request: Request, boardId: string, permission: Permission): Promise<Access | Response> {
    try {
      return await requireAccess(db, authSecret, token(request), boardId, permission);
    } catch (error) {
      if (error instanceof AccessError) return problem(error.status, error.message);
      throw error;
    }
  }

  async function signedIn(request: Request): Promise<string | Response> {
    try {
      return await verifyToken(token(request), authSecret);
    } catch (error) {
      if (error instanceof AccessError) return problem(error.status, error.message);
      throw error;
    }
  }

  const internal = (boardId: string, path: string) =>
    `${deps.syncHttpUrl}/internal/boards/${encodeURIComponent(boardId)}${path}`;
  const headers = { authorization: `Bearer ${deps.internalSecret}`, "content-type": "application/json" };

  /** Asks the sync server, which holds the live board. A Response means it could not answer. */
  async function objectExists(boardId: string, objectId: string): Promise<boolean | Response> {
    try {
      const response = await fetch(internal(boardId, `/objects/${encodeURIComponent(objectId)}`), {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
      if (response.ok) return true;
      if (response.status === 404) return false;
      throw new Error(`answered ${response.status}`);
    } catch (error) {
      console.error("Sync server unreachable:", (error as Error).message);
      return problem(503, "The board server is not reachable. Try again.");
    }
  }

  /** Lets open boards fetch comments again, and notified people their notifications. */
  async function announce(boardId: string, notify: string[]): Promise<void> {
    try {
      await fetch(internal(boardId, "/comments-changed"), {
        method: "POST",
        headers,
        body: JSON.stringify({ notify }),
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
    } catch (error) {
      // Not fatal: the comment is saved, and browsers fetch again when they reconnect.
      console.warn("Could not tell the sync server about new comments:", (error as Error).message);
    }
  }

  return {
    /** The people who can open the board, for the @ list. No emails. */
    async listPeople(request: Request, boardId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "read");
      if (access instanceof Response) return access;
      const people = await listBoardPeople(db, boardId);
      return Response.json({ people: people.map((p) => ({ id: p.userId, name: p.name, role: p.role })) }, NO_STORE);
    },

    async listThreads(request: Request, boardId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "read");
      if (access instanceof Response) return access;
      return Response.json({ threads: (await listThreads(db, boardId)).map(publicThread) }, NO_STORE);
    },

    async createThread(request: Request, boardId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "comment");
      if (access instanceof Response) return access;
      const input = await readBody(request, newThreadSchema);
      if (input instanceof Response) return input;
      const exists = await objectExists(boardId, input.object_id);
      if (exists instanceof Response) return exists;
      if (!exists) return problem(404, "That object is not on the board.");
      const posted = await createThread(db, {
        boardId,
        objectId: input.object_id,
        authorId: access.userId,
        body: input.body,
        mentions: input.mentions,
      });
      await announce(boardId, posted.notified);
      return Response.json({ thread_id: posted.threadId, comment_id: posted.commentId }, { status: 201 });
    },

    async reply(request: Request, boardId: string, threadId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "comment");
      if (access instanceof Response) return access;
      const input = await readBody(request, replySchema);
      if (input instanceof Response) return input;
      const posted = await addReply(db, {
        boardId,
        threadId,
        authorId: access.userId,
        body: input.body,
        mentions: input.mentions,
      });
      if (!posted) return problem(404, "Thread not found");
      await announce(boardId, posted.notified);
      return Response.json({ thread_id: posted.threadId, comment_id: posted.commentId }, { status: 201 });
    },

    async resolve(request: Request, boardId: string, threadId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "comment");
      if (access instanceof Response) return access;
      const input = await readBody(request, resolveSchema);
      if (input instanceof Response) return input;
      if (!(await setThreadResolved(db, boardId, threadId, access.userId, input.resolved))) {
        return problem(404, "Thread not found");
      }
      await announce(boardId, []);
      return Response.json({ resolved: input.resolved });
    },

    async listNotifications(request: Request): Promise<Response> {
      const userId = await signedIn(request);
      if (userId instanceof Response) return userId;
      const { unread, items } = await listNotifications(db, userId);
      return Response.json({ unread, notifications: items.map(publicNotification) }, NO_STORE);
    },

    async readNotifications(request: Request): Promise<Response> {
      const userId = await signedIn(request);
      if (userId instanceof Response) return userId;
      const input = await readBody(request, readNotificationsSchema);
      if (input instanceof Response) return input;
      await markNotificationsRead(db, userId, "ids" in input ? input.ids : undefined);
      return Response.json({ unread: await unreadCount(db, userId) });
    },
  };
}

export type CommentsApi = ReturnType<typeof createCommentsApi>;

function publicThread(thread: ThreadView) {
  return {
    id: thread.id,
    object_id: thread.objectId,
    created_at: thread.createdAt,
    resolved_at: thread.resolvedAt,
    resolved_by: thread.resolvedBy,
    comments: thread.comments.map((c) => ({
      id: c.id,
      author_id: c.authorId,
      author: c.authorName ?? (c.aiJobId ? AI_AUTHOR : "Deleted user"),
      by_ai: c.aiJobId !== null,
      body: c.body,
      mentions: c.mentions,
      created_at: c.createdAt,
    })),
  };
}

const EXCERPT_LENGTH = 140;
export const AI_AUTHOR = "Mirro AI";

function publicNotification(n: NotificationView) {
  return {
    id: n.id,
    kind: n.kind,
    created_at: n.createdAt,
    read: n.readAt !== null,
    board_id: n.boardId,
    board_title: n.boardTitle,
    thread_id: n.threadId,
    object_id: n.objectId,
    actor: n.actor ?? "Deleted user",
    excerpt: n.body.length > EXCERPT_LENGTH ? `${n.body.slice(0, EXCERPT_LENGTH - 1)}…` : n.body,
  };
}
