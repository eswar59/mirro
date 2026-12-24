import { AccessError, bearerToken, requireAccess, signToken } from "@mirro/auth";
import { type Db, createEvalBoard } from "@mirro/db";
import type { Permission } from "@mirro/shared";

export interface ApiDeps {
  db: Db;
  authSecret: string;
  internalSecret: string;
  syncHttpUrl: string;
  evalHooks: boolean;
}

const SYNC_TIMEOUT_MS = 15_000;

/** The REST API as plain functions, so tests can call it without starting Next.js. */
export function createApi(deps: ApiDeps) {
  /** Checks the role, then passes the call to the sync server, which owns the live board. */
  async function forward(
    request: Request,
    boardId: string,
    permission: Permission,
    path: string,
  ): Promise<Response> {
    const token = bearerToken(request.headers.get("authorization"));
    try {
      await requireAccess(deps.db, deps.authSecret, token, boardId, permission);
    } catch (error) {
      if (error instanceof AccessError) return problem(error.status, error.message);
      throw error;
    }

    const body = request.method === "GET" ? undefined : await request.text();
    const url = `${deps.syncHttpUrl}/internal/boards/${encodeURIComponent(boardId)}${path}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: request.method,
        headers: {
          authorization: `Bearer ${deps.internalSecret}`,
          "content-type": "application/json",
        },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
    } catch (error) {
      console.error("Sync server unreachable:", error);
      return problem(503, "The board server is not reachable. Try again.");
    }
    return new Response(response.body, {
      status: response.status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }

  return {
    async createEvalSession(): Promise<Response> {
      if (!deps.evalHooks) return problem(404, "Not found");
      const { boardId, userIds } = await createEvalBoard(deps.db);
      const sign = (userId: string) => signToken(userId, deps.authSecret);
      return Response.json(
        {
          board_id: boardId,
          owner_token: await sign(userIds.owner),
          editor_token: await sign(userIds.editor),
          commenter_token: await sign(userIds.commenter),
          viewer_token: await sign(userIds.viewer),
        },
        { status: 201 },
      );
    },

    listObjects: (request: Request, boardId: string) =>
      forward(request, boardId, "read", "/objects"),

    createObject: (request: Request, boardId: string) =>
      forward(request, boardId, "edit", "/objects"),

    updateObject: (request: Request, boardId: string, objectId: string) =>
      forward(request, boardId, "edit", `/objects/${encodeURIComponent(objectId)}`),
  };
}

export type Api = ReturnType<typeof createApi>;

function problem(status: number, error: string): Response {
  return Response.json({ error }, { status });
}
