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
import { type BoardObject, MIN_CLUSTER_NOTES, can } from "@mirro/shared";
import { CLUSTER_JSON_SCHEMA, CLUSTER_SYSTEM_PROMPT, clusterPrompt, layoutClusters, parseClusters } from "./cluster";
import { DIAGRAM_JSON_SCHEMA, DIAGRAM_SYSTEM_PROMPT, parseDiagram } from "./diagram";
import { type Box, type RunObject, buildRunObjects, placeBeside } from "./layout";
import { type Llm, PermanentError, RetryableError } from "./llm";
import { SUMMARY_JSON_SCHEMA, SUMMARY_SYSTEM_PROMPT, layoutSummary, parseSummary, summaryPrompt } from "./summary";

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
const UNUSABLE_DIAGRAM = "The AI did not return a usable diagram. Try rewording your request.";
const UNUSABLE_CLUSTER = "The AI could not sort these notes. Try again.";
const NOTES_GONE = "The selected sticky notes are no longer on the board.";
const UNUSABLE_SUMMARY = "The AI did not return a usable summary. Try again.";
const NOTHING_TO_SUMMARIZE = "There is nothing on the board to summarize yet.";

/** Builds the run from the board as it is just before it is applied. */
type Plan = (existing: BoardObject[]) => {
  objects: RunObject[];
  moves?: { id: string; x: number; y: number }[];
  bounds: Box;
};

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
    const plan = await PLANNERS[job.kind](deps, job);
    if (!(await markApplying(db, job))) return; // another worker took over
    // Checked again: the person may have lost edit rights while the AI was working.
    const by = await requireEditor(db, job);

    const existing = await boardObjects(deps, job);
    const { objects, moves = [], bounds } = plan(existing);
    const result = await callSync<{ created: string[]; moved: string[]; alreadyApplied: boolean }>(
      deps,
      "POST",
      `${boardPath(job)}/ai-runs`,
      { runId: job.id, kind: job.kind, prompt: job.prompt, by, objects, moves },
    );
    await finishJob(db, job, {
      objectIds: [...result.created, ...result.moved],
      // Applied by an earlier try: report where that result really is.
      bounds: (result.alreadyApplied && framesAround(existing, result.created)) || bounds,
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

async function planDiagram(deps: WorkerDeps, job: AiJob): Promise<Plan> {
  const diagram = await askLlm(
    deps,
    { system: DIAGRAM_SYSTEM_PROMPT, prompt: `Topic of the diagram:\n${job.prompt}`, schema: DIAGRAM_JSON_SCHEMA },
    parseDiagram,
    UNUSABLE_DIAGRAM,
  );
  return (existing) => buildRunObjects(job.id, job.prompt, diagram, placeBeside(existing));
}

/**
 * Reads the chosen notes, asks the LLM for themes, and plans a frame per theme
 * beside everything else. Notes deleted before the run is applied are left out.
 */
async function planCluster(deps: WorkerDeps, job: AiJob): Promise<Plan> {
  const wanted = new Set(job.input?.noteIds ?? []);
  const isWanted = (o: BoardObject) => o.type === "sticky" && wanted.has(o.id);
  const notes = (await boardObjects(deps, job)).filter(isWanted);
  if (notes.length < MIN_CLUSTER_NOTES) throw new PermanentError(NOTES_GONE);
  const { prompt, aliases } = clusterPrompt(notes);
  const themes = await askLlm(
    deps,
    { system: CLUSTER_SYSTEM_PROMPT, prompt, schema: CLUSTER_JSON_SCHEMA },
    (text) => parseClusters(text, aliases),
    UNUSABLE_CLUSTER,
  );
  return (existing) => {
    const current = new Map(existing.filter(isWanted).map((o) => [o.id, o]));
    const others = existing.filter((o) => !wanted.has(o.id));
    const laid = layoutClusters(job.id, themes, current, placeBeside(others));
    if (!laid) throw new PermanentError(NOTES_GONE);
    return { objects: laid.frames, moves: laid.moves, bounds: laid.bounds };
  };
}

/**
 * Reads the board's text and asks the LLM for a summary and action items.
 * An empty board fails before any LLM call.
 */
async function planSummary(deps: WorkerDeps, job: AiJob): Promise<Plan> {
  const input = summaryPrompt(await boardObjects(deps, job));
  if (!input) throw new PermanentError(NOTHING_TO_SUMMARIZE);
  const summary = await askLlm(
    deps,
    { system: SUMMARY_SYSTEM_PROMPT, prompt: input.prompt, schema: SUMMARY_JSON_SCHEMA },
    parseSummary,
    UNUSABLE_SUMMARY,
  );
  return (existing) => layoutSummary(job.id, summary, placeBeside(existing));
}

const PLANNERS: Record<AiJob["kind"], (deps: WorkerDeps, job: AiJob) => Promise<Plan>> = {
  diagram: planDiagram,
  cluster: planCluster,
  summary: planSummary,
};

const boardPath = (job: AiJob) => `/internal/boards/${encodeURIComponent(job.boardId)}`;

async function boardObjects(deps: WorkerDeps, job: AiJob): Promise<BoardObject[]> {
  return (await callSync<{ objects: BoardObject[] }>(deps, "GET", `${boardPath(job)}/objects`)).objects;
}

/** The box around the frames a run made, if they are on the board. */
function framesAround(existing: BoardObject[], created: string[]): Box | null {
  const ids = new Set(created);
  const frames = existing.filter((o) => o.type === "frame" && ids.has(o.id));
  if (frames.length === 0) return null;
  const x = Math.min(...frames.map((f) => f.x));
  const y = Math.min(...frames.map((f) => f.y));
  const w = Math.max(...frames.map((f) => f.x + f.w)) - x;
  const h = Math.max(...frames.map((f) => f.y + f.h)) - y;
  return { x, y, w, h };
}

/** Asks the LLM up to three times. An answer `parse` cannot use counts as a failed try. */
async function askLlm<T>(
  deps: WorkerDeps,
  request: { system: string; prompt: string; schema: object },
  parse: (text: string) => T | null,
  unusable: string,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= LLM_TRIES; attempt++) {
    try {
      const text = await deps.llm.generateJson(request);
      const result = parse(text);
      if (result) return result;
      console.warn(`The LLM returned an unusable answer (try ${attempt}): ${text.slice(0, 200)}`);
      lastError = new PermanentError(unusable);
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
    throw new PermanentError("The AI's result could not be placed on the board.");
  }
  return (await response.json()) as T;
}
