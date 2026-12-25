import { type Access, AccessError, bearerToken, requireAccess } from "@mirro/auth";
import { type VersionSummary, getVersion, listVersions } from "@mirro/db";
import { type Permission, versionInputSchema } from "@mirro/shared";
import type { ApiDeps } from "./api";
import { problem, readBody } from "./http";

const SYNC_TIMEOUT_MS = 15_000;
const NO_STORE = { headers: { "cache-control": "no-store" } };

/**
 * Version history. Anyone who can open the board can look at versions; saving
 * one and restoring change the board, so they need edit rights. Both go through
 * the sync server, which holds the live board.
 */
export function createVersionsApi(deps: ApiDeps) {
  const { db, authSecret } = deps;

  async function onBoard(request: Request, boardId: string, permission: Permission): Promise<Access | Response> {
    try {
      return await requireAccess(db, authSecret, bearerToken(request.headers.get("authorization")), boardId, permission);
    } catch (error) {
      if (error instanceof AccessError) return problem(error.status, error.message);
      throw error;
    }
  }

  async function toSync(boardId: string, path: string, body: object): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${deps.syncHttpUrl}/internal/boards/${encodeURIComponent(boardId)}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${deps.internalSecret}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
    } catch (error) {
      console.error("Sync server unreachable:", (error as Error).message);
      return problem(503, "The board server is not reachable. Try again.");
    }
    return new Response(response.body, { status: response.status, headers: { "content-type": "application/json" } });
  }

  return {
    async list(request: Request, boardId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "read");
      if (access instanceof Response) return access;
      return Response.json({ versions: (await listVersions(db, boardId)).map(publicVersion) }, NO_STORE);
    },

    async get(request: Request, boardId: string, versionId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "read");
      if (access instanceof Response) return access;
      const version = await getVersion(db, boardId, versionId);
      if (!version) return problem(404, "Version not found");
      return Response.json({ ...publicVersion(version), objects: version.objects }, NO_STORE);
    },

    async save(request: Request, boardId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "edit");
      if (access instanceof Response) return access;
      const input = await readBody(request, versionInputSchema);
      if (input instanceof Response) return input;
      return toSync(boardId, "/versions", { name: input.name, by: access.userId });
    },

    async restore(request: Request, boardId: string, versionId: string): Promise<Response> {
      const access = await onBoard(request, boardId, "edit");
      if (access instanceof Response) return access;
      return toSync(boardId, `/versions/${encodeURIComponent(versionId)}/restore`, { by: access.userId });
    },
  };
}

export type VersionsApi = ReturnType<typeof createVersionsApi>;

function publicVersion(v: VersionSummary) {
  return {
    id: v.id,
    kind: v.kind,
    name: v.name,
    object_count: v.objectCount,
    created_at: v.createdAt,
    created_by: v.createdBy,
  };
}
