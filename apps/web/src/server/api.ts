import { type Access, AccessError, bearerToken, requireAccess, signToken } from "@mirro/auth";
import { type AiJob, type Db, countActiveJobs, createEvalBoard, enqueueJob, getJob } from "@mirro/db";
import { JOB_PERMISSION, type Permission, clusterRequestSchema, critiqueRequestSchema, diagramRequestSchema } from "@mirro/shared";
import { problem } from "./http";

export interface ApiDeps {
  db: Db;
  authSecret: string;
  internalSecret: string;
  syncHttpUrl: string;
  evalHooks: boolean;
}

const SYNC_TIMEOUT_MS = 15_000;
/** Jobs waiting or running on one board. More are refused, so nobody can run up the AI bill. */
export const MAX_ACTIVE_JOBS = 3;

/** The REST API as plain functions, so tests can call it without starting Next.js. */
export function createApi(deps: ApiDeps) {
  /** The role check shared by every board endpoint. A Response means "refused". */
  async function authorize(
    request: Request,
    boardId: string,
    permission: Permission,
  ): Promise<Access | Response> {
    const token = bearerToken(request.headers.get("authorization"));
    try {
      return await requireAccess(deps.db, deps.authSecret, token, boardId, permission);
    } catch (error) {
      if (error instanceof AccessError) return problem(error.status, error.message);
      throw error;
    }
  }

  /** Checks the role, then passes the call to the sync server, which owns the live board. */
  async function forward(
    request: Request,
    boardId: string,
    permission: Permission,
    path: string,
  ): Promise<Response> {
    const access = await authorize(request, boardId, permission);
    if (access instanceof Response) return access;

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

    /** Queues the job and answers at once. The worker does the slow part. */
    async createDiagramJob(request: Request, boardId: string): Promise<Response> {
      const access = await authorize(request, boardId, "edit");
      if (access instanceof Response) return access;
      const input = diagramRequestSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) return problem(400, "Send { prompt } with 3 to 1000 characters");
      if ((await countActiveJobs(deps.db, boardId)) >= MAX_ACTIVE_JOBS) {
        return problem(429, "The AI is busy with this board. Wait for a job to finish.");
      }
      const job = await enqueueJob(deps.db, {
        boardId,
        userId: access.userId,
        kind: "diagram",
        prompt: input.data.prompt,
      });
      return Response.json(publicJob(job), { status: 202 });
    },

    /** Queues sorting the given sticky notes into themes. The worker checks which still exist. */
    async createClusterJob(request: Request, boardId: string): Promise<Response> {
      const access = await authorize(request, boardId, "edit");
      if (access instanceof Response) return access;
      const input = clusterRequestSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) return problem(400, "Send { note_ids } with 2 to 100 sticky note ids");
      if ((await countActiveJobs(deps.db, boardId)) >= MAX_ACTIVE_JOBS) {
        return problem(429, "The AI is busy with this board. Wait for a job to finish.");
      }
      const noteIds = input.data.note_ids;
      const job = await enqueueJob(deps.db, {
        boardId,
        userId: access.userId,
        kind: "cluster",
        prompt: `Group ${noteIds.length} sticky notes`,
        input: { noteIds },
      });
      return Response.json(publicJob(job), { status: 202 });
    },

    /** Queues a summary of the whole board. The worker reads the board itself. */
    async createSummaryJob(request: Request, boardId: string): Promise<Response> {
      const access = await authorize(request, boardId, "edit");
      if (access instanceof Response) return access;
      if ((await countActiveJobs(deps.db, boardId)) >= MAX_ACTIVE_JOBS) {
        return problem(429, "The AI is busy with this board. Wait for a job to finish.");
      }
      const job = await enqueueJob(deps.db, {
        boardId,
        userId: access.userId,
        kind: "summary",
        prompt: "Summarize the board",
      });
      return Response.json(publicJob(job), { status: 202 });
    },

    /** Queues a review of the design. It only leaves comments, so commenters may ask too. */
    async createCritiqueJob(request: Request, boardId: string): Promise<Response> {
      const access = await authorize(request, boardId, JOB_PERMISSION.critique);
      if (access instanceof Response) return access;
      const input = critiqueRequestSchema.safeParse((await request.json().catch(() => null)) ?? {});
      if (!input.success) return problem(400, "Send { focus } with at most 500 characters, or nothing");
      if ((await countActiveJobs(deps.db, boardId)) >= MAX_ACTIVE_JOBS) {
        return problem(429, "The AI is busy with this board. Wait for a job to finish.");
      }
      const { focus } = input.data;
      const job = await enqueueJob(deps.db, {
        boardId,
        userId: access.userId,
        kind: "critique",
        prompt: focus ? `Critique the design, focusing on: ${focus}` : "Critique the design",
        input: { focus },
      });
      return Response.json(publicJob(job), { status: 202 });
    },

    async getAiJob(request: Request, boardId: string, jobId: string): Promise<Response> {
      const access = await authorize(request, boardId, "read");
      if (access instanceof Response) return access;
      const job = await getJob(deps.db, jobId);
      // A job from another board is "not found", so ids cannot be probed.
      if (!job || job.boardId !== boardId) return problem(404, "Job not found");
      return Response.json(publicJob(job), { headers: { "cache-control": "no-store" } });
    },
  };
}

export type Api = ReturnType<typeof createApi>;

/** Only what the browser needs; never the claim token or the user id. */
function publicJob(job: AiJob) {
  return {
    job_id: job.id,
    kind: job.kind,
    status: job.status,
    error: job.error,
    result: job.result,
  };
}

