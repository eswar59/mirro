import { setTimeout as sleep } from "node:timers/promises";
import {
  type AiJob,
  type Db,
  claimJob,
  failJob,
  finishJob,
  getBoardAccess,
  markApplying,
  retryJobLater,
} from "@mirro/db";
import { type BoardObject, type Diagram, can } from "@mirro/shared";
import { DIAGRAM_JSON_SCHEMA, DIAGRAM_SYSTEM_PROMPT, parseDiagram } from "./diagram";
import { buildRunObjects, placeBeside } from "./layout";
import { type Llm, PermanentError, RetryableError } from "./llm";

export interface WorkerDeps {
  db: Db;
  llm: Llm;
  syncHttpUrl: string;
  internalSecret: string;
  /** A job claimed this long ago without finishing is taken over by another worker. */
  staleAfterMs?: number;
  /** The wait before a failed job is tried again grows by this much per try. */
  retryDelayMs?: number;
  /** The wait between calls to the LLM grows by this much per call. */
  llmRetryDelayMs?: number;
}

export const MAX_CLAIMS = 3;
const LLM_TRIES = 3;
const SYNC_TIMEOUT_MS = 15_000;
const UNUSABLE = "The AI did not return a usable diagram. Try rewording your request.";

/** Claims one job and runs it. Returns the job, or null if none was waiting. */
export async function processNextJob(deps: WorkerDeps): Promise<AiJob | null> {
  const job = await claimJob(deps.db, deps.staleAfterMs ?? 5 * 60_000);
  if (job) await runJob(deps, job);
  return job;
}

/** Runs jobs until stopped. One job at a time; start more workers for more. */
export function startWorker(deps: WorkerDeps & { pollMs?: number }) {
  const stopped = new AbortController();
  const loop = (async () => {
    while (!stopped.signal.aborted) {
      let job: AiJob | null = null;
      try {
        job = await processNextJob(deps);
      } catch (error) {
        console.error("Worker could not claim a job:", error);
      }
      if (!job) await sleep(deps.pollMs ?? 1000, undefined, { signal: stopped.signal }).catch(() => {});
    }
  })();
  return {
    /** Finishes the current job, then stops. */
    async stop(): Promise<void> {
      stopped.abort();
      await loop;
    },
  };
}

async function runJob(deps: WorkerDeps, job: AiJob): Promise<void> {
  const { db } = deps;
  if (job.attempts > MAX_CLAIMS) {
    await failJob(db, job, "The AI job kept failing. Try again.");
    return;
  }
  try {
    await requireEditor(db, job);
    const diagram = await generateDiagram(deps, job.prompt);
    if (!(await markApplying(db, job))) return; // another worker took over
    // Checked again: the person may have lost edit rights while the AI was working.
    const by = await requireEditor(db, job);

    const path = `/internal/boards/${encodeURIComponent(job.boardId)}`;
    const { objects: existing } = await callSync<{ objects: BoardObject[] }>(deps, "GET", `${path}/objects`);
    const { objects, bounds } = buildRunObjects(job.id, job.prompt, diagram, placeBeside(existing));
    const result = await callSync<{ created: string[]; alreadyApplied: boolean }>(
      deps,
      "POST",
      `${path}/ai-runs`,
      { runId: job.id, kind: job.kind, prompt: job.prompt, by, objects },
    );
    // Applied by an earlier try: report where that diagram really is.
    const frame = existing.find((o) => o.id === `${job.id}-f`);
    await finishJob(db, job, {
      objectIds: result.created,
      bounds: result.alreadyApplied && frame ? { x: frame.x, y: frame.y, w: frame.w, h: frame.h } : bounds,
    });
  } catch (error) {
    if (error instanceof PermanentError) {
      await failJob(db, job, error.message);
      return;
    }
    console.error(`AI job ${job.id} failed on try ${job.attempts}:`, error);
    if (job.attempts < MAX_CLAIMS) {
      await retryJobLater(db, job, (deps.retryDelayMs ?? 5_000) * job.attempts);
    } else {
      await failJob(db, job, "Something went wrong while drawing. Try again.");
    }
  }
}

async function requireEditor(db: Db, job: AiJob): Promise<string> {
  const access = await getBoardAccess(db, job.boardId, job.userId);
  if (!access.boardExists) throw new PermanentError("The board no longer exists.");
  if (!access.role || !can(access.role, "edit")) {
    throw new PermanentError("You can no longer edit this board.");
  }
  return access.userName ?? "Someone";
}

/** Asks the LLM up to three times. Bad JSON counts as a failed try. */
async function generateDiagram(deps: WorkerDeps, prompt: string): Promise<Diagram> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= LLM_TRIES; attempt++) {
    try {
      const text = await deps.llm.generateJson({
        system: DIAGRAM_SYSTEM_PROMPT,
        prompt: `Topic of the diagram:\n${prompt}`,
        schema: DIAGRAM_JSON_SCHEMA,
      });
      const diagram = parseDiagram(text);
      if (diagram) return diagram;
      console.warn(`The LLM returned an unusable diagram (try ${attempt}): ${text.slice(0, 200)}`);
      lastError = new PermanentError(UNUSABLE);
    } catch (error) {
      if (!(error instanceof RetryableError)) throw error;
      console.warn(`LLM call failed (try ${attempt}): ${error.message}`);
      lastError = error;
    }
    if (attempt < LLM_TRIES) await sleep((deps.llmRetryDelayMs ?? 1_000) * attempt);
  }
  throw lastError;
}

async function callSync<T>(deps: WorkerDeps, method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${deps.syncHttpUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${deps.internalSecret}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
    });
  } catch (error) {
    throw new RetryableError(`Sync server unreachable: ${(error as Error).message}`);
  }
  if (response.status >= 500) throw new RetryableError(`Sync server answered ${response.status}`);
  if (!response.ok) {
    console.error(`Sync server refused ${method} ${path}: ${response.status} ${await response.text()}`);
    throw new PermanentError("The diagram could not be placed on the board.");
  }
  return (await response.json()) as T;
}
