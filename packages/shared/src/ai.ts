import * as Y from "yjs";
import { z } from "zod";
import { InvalidObjectError, createObject, objectsOf } from "./board";
import { createObjectSchema } from "./objects";

export const JOB_STATUSES = ["queued", "generating", "applying", "done", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export type JobKind = "diagram";

export const MAX_PROMPT_LENGTH = 1000;
export const MAX_NODES = 30;
export const MAX_EDGES = 60;
const MAX_LABEL_LENGTH = 120;

export const diagramRequestSchema = z.object({
  prompt: z.string().trim().min(3).max(MAX_PROMPT_LENGTH),
});

/** What the LLM must send back. Checked before anything touches the board. */
export const diagramSchema = z.object({
  nodes: z
    .array(
      z.object({
        id: z.coerce.string().trim().min(1).max(64),
        label: z.string().transform((s) => s.trim().slice(0, MAX_LABEL_LENGTH)),
        shape: z.enum(["rect", "ellipse"]).catch("rect"),
      }),
    )
    .min(1)
    .transform((nodes) => nodes.slice(0, MAX_NODES)),
  edges: z
    .array(z.object({ from: z.coerce.string(), to: z.coerce.string() }))
    .default([])
    .transform((edges) => edges.slice(0, MAX_EDGES)),
});
export type Diagram = z.output<typeof diagramSchema>;

/** One AI run as the worker sends it to the sync server: final objects with their ids. */
export const aiRunInputSchema = z.object({
  runId: z.string().min(1).max(64),
  kind: z.literal("diagram"),
  prompt: z.string().max(MAX_PROMPT_LENGTH),
  by: z.string().max(200),
  objects: z.array(z.looseObject({ id: z.string().min(1).max(64) })).min(1).max(200),
});
export type AiRunInput = z.input<typeof aiRunInputSchema>;

export interface AiRun {
  id: string;
  kind: string;
  prompt: string;
  by: string;
  at: number;
  /** Ids of the objects this run made. */
  created: string[];
  undone: boolean;
}

/**
 * Every AI run is recorded in the document itself, next to "objects":
 *   "aiRuns": Y.Map<runId, Y.Map<field, value>>
 * So every browser knows what the AI made, and undoing it is an ordinary edit.
 */
export function aiRunsOf(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>("aiRuns");
}

/**
 * Adds every object of a run and its record in ONE transaction, so others see
 * the whole diagram at once. Applying the same run again changes nothing.
 */
export function applyAiRun(
  doc: Y.Doc,
  input: AiRunInput,
  origin?: unknown,
): { created: string[]; alreadyApplied: boolean } {
  const run = aiRunInputSchema.parse(input);
  const existing = aiRunsOf(doc).get(run.runId);
  if (existing instanceof Y.Map) {
    return { created: readRun(run.runId, existing)?.created ?? [], alreadyApplied: true };
  }

  // Check everything first: a Yjs transaction cannot be rolled back halfway.
  const objects = run.objects.map(({ id, ...fields }) => ({ id, fields: createObjectSchema.parse(fields) }));
  const ids = new Set<string>();
  for (const { id } of objects) {
    if (ids.has(id) || objectsOf(doc).has(id)) throw new InvalidObjectError(`Duplicate object id ${id}`);
    ids.add(id);
  }

  doc.transact(() => {
    for (const { id, fields } of objects) createObject(doc, fields, origin, id);
    const record = new Y.Map<unknown>();
    record.set("kind", run.kind);
    record.set("prompt", run.prompt);
    record.set("by", run.by);
    record.set("at", Date.now());
    record.set("created", [...ids]);
    record.set("undone", false);
    aiRunsOf(doc).set(run.runId, record);
  }, origin);
  return { created: [...ids], alreadyApplied: false };
}

/** Deletes what the run made (whatever is still there) and marks it undone. */
export function undoAiRun(doc: Y.Doc, runId: string, origin?: unknown): boolean {
  const record = aiRunsOf(doc).get(runId);
  const run = record instanceof Y.Map ? readRun(runId, record) : undefined;
  if (!record || !run || run.undone) return false;
  const objects = objectsOf(doc);
  doc.transact(() => {
    for (const id of run.created) objects.delete(id);
    record.set("undone", true);
  }, origin);
  return true;
}

/** Newest first. Entries that do not look like a run are skipped. */
export function listAiRuns(doc: Y.Doc): AiRun[] {
  const runs: AiRun[] = [];
  for (const [id, record] of aiRunsOf(doc).entries()) {
    const run = record instanceof Y.Map ? readRun(id, record) : undefined;
    if (run) runs.push(run);
  }
  return runs.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
}

function readRun(id: string, record: Y.Map<unknown>): AiRun | undefined {
  const created = record.get("created");
  if (!Array.isArray(created)) return undefined;
  return {
    id,
    kind: String(record.get("kind") ?? ""),
    prompt: String(record.get("prompt") ?? ""),
    by: String(record.get("by") ?? ""),
    at: Number(record.get("at")) || 0,
    created: created.filter((c): c is string => typeof c === "string"),
    undone: record.get("undone") === true,
  };
}
