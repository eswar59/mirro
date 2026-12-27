import { type Access, AccessError, bearerToken, requireAccess, signToken } from "@mirro/auth";
import { type AiJob, type Db, type JobInput, countActiveJobs, createEvalBoard, enqueueJob, getJob } from "@mirro/db";
import { DAILY_AI_LIMIT_REACHED, JOB_PERMISSION, type JobKind, type Permission, clusterRequestSchema, critiqueRequestSchema, diagramRequestSchema } from "@mirro/shared";
import { problem } from "./http";
import { LIMITS, type Limits, aiBudgetLeft, checkLimits, clientIp } from "./limits";

export interface ApiDeps {
  db: Db;
  authSecret: string;
  internalSecret: string;
  syncHttpUrl: string;
  evalHooks: boolean;
  /** Behind a proxy that sets X-Forwarded-For: per-IP limits apply. */
  trustProxy?: boolean;
  aiDailyTokenLimit?: number;
  /** Tests make some limits small. */
  limits?: Partial<Limits>;
}

const SYNC_TIMEOUT_MS = 15_000;
/** Bigger boards are not put in the page; they load over the WebSocket only. */
export const MAX_PAGE_STATE_CHARS = 4 * 1024 * 1024;
/** The page waits at most this long for the board; after that it is sent without it. */
const PAGE_STATE_TIMEOUT_MS = 2_000;
/** Jobs waiting or running on one board. More are refused, so nobody can run up the AI bill. */
export const MAX_ACTIVE_JOBS = 3;

/** The REST API as plain functions, so tests can call it without starting Next.js. */
export function createApi(deps: ApiDeps) {
  const limits = { ...LIMITS, ...deps.limits };

  /**
   * Every AI job passes here: the board's queue, the person's hourly limit and
   * the day's AI budget, in that order, before anything is queued.
   */
  async function startJob(
    access: Access,
    boardId: string,
    job: { kind: JobKind; prompt: string; input?: JobInput },
  ): Promise<Response> {
    if ((await countActiveJobs(deps.db, boardId)) >= MAX_ACTIVE_JOBS) {
      return problem(429, "The AI is busy with this board. Wait for a job to finish.");
    }
    const refused = await checkLimits(
      deps.db,
      [{ key: `ai:user:${access.userId}`, limit: limits.aiJobsPerUser }],
      "You have asked the AI for a lot this hour",
    );
    if (refused) return refused;
    if (!(await aiBudgetLeft(deps.db, deps.aiDailyTokenLimit ?? Number.POSITIVE_INFINITY))) {
      return problem(429, DAILY_AI_LIMIT_REACHED);
    }
    const queued = await enqueueJob(deps.db, { boardId, userId: access.userId, ...job });
    return Response.json(publicJob(queued), { status: 202 });
  }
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
    /**
     * The whole board as base64, for the board page to send with the HTML, so the browser
     * draws before its WebSocket is open. Same check as the WebSocket. Null when the token
     * cannot read the board, the board is too big, or the sync server does not answer:
     * the page then works as before.
     */
    async boardState(token: string | null, boardId: string): Promise<string | null> {
      if (!token) return null;
      try {
        await requireAccess(deps.db, deps.authSecret, token, boardId, "read");
        const response = await fetch(`${deps.syncHttpUrl}/internal/boards/${encodeURIComponent(boardId)}/state`, {
          headers: { authorization: `Bearer ${deps.internalSecret}` },
          cache: "no-store",
          signal: AbortSignal.timeout(PAGE_STATE_TIMEOUT_MS),
        });
        if (!response.ok) return null;
        const { state } = (await response.json()) as { state?: unknown };
        return typeof state === "string" && state.length <= MAX_PAGE_STATE_CHARS ? state : null;
      } catch (error) {
        if (!(error instanceof AccessError)) console.error("Board state for the page failed:", error);
        return null;
      }
    },

    async createEvalSession(request: Request): Promise<Response> {
      if (!deps.evalHooks) return problem(404, "Not found");
      const ip = clientIp(request, deps.trustProxy ?? false);
      const refused = await checkLimits(deps.db, [{ key: ip && `eval:ip:${ip}`, limit: limits.evalPerIp }]);
      if (refused) return refused;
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
      return startJob(access, boardId, { kind: "diagram", prompt: input.data.prompt });
    },

    /** Queues sorting the given sticky notes into themes. The worker checks which still exist. */
    async createClusterJob(request: Request, boardId: string): Promise<Response> {
      const access = await authorize(request, boardId, "edit");
      if (access instanceof Response) return access;
      const input = clusterRequestSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) return problem(400, "Send { note_ids } with 2 to 100 sticky note ids");
      const noteIds = input.data.note_ids;
      return startJob(access, boardId, { kind: "cluster", prompt: `Group ${noteIds.length} sticky notes`, input: { noteIds } });
    },

    /** Queues a summary of the whole board. The worker reads the board itself. */
    async createSummaryJob(request: Request, boardId: string): Promise<Response> {
      const access = await authorize(request, boardId, "edit");
      if (access instanceof Response) return access;
      return startJob(access, boardId, { kind: "summary", prompt: "Summarize the board" });
    },

    /** Queues a review of the design. It only leaves comments, so commenters may ask too. */
    async createCritiqueJob(request: Request, boardId: string): Promise<Response> {
      const access = await authorize(request, boardId, JOB_PERMISSION.critique);
      if (access instanceof Response) return access;
      const input = critiqueRequestSchema.safeParse((await request.json().catch(() => null)) ?? {});
      if (!input.success) return problem(400, "Send { focus } with at most 500 characters, or nothing");
      const { focus } = input.data;
      const prompt = focus ? `Critique the design, focusing on: ${focus}` : "Critique the design";
      return startJob(access, boardId, { kind: "critique", prompt, input: { focus } });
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

