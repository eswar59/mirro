import * as Y from "yjs";
import { z } from "zod";
import { InvalidObjectError, createObject, getObject, objectsOf, updateObject } from "./board";
import { createObjectSchema } from "./objects";
import type { Permission } from "./roles";

export const JOB_STATUSES = ["queued", "generating", "applying", "done", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const JOB_KINDS = ["diagram", "cluster", "summary", "critique"] as const;
export type JobKind = (typeof JOB_KINDS)[number];
/** A critique only adds comments, so commenters may ask for one; the others change the board. */
export const JOB_PERMISSION: Record<JobKind, Permission> = {
  diagram: "edit",
  cluster: "edit",
  summary: "edit",
  critique: "comment",
};
export const MAX_FOCUS_LENGTH = 500;
/** Shown when the day's AI token budget (AI_DAILY_TOKEN_LIMIT) is used up. */
export const DAILY_AI_LIMIT_REACHED = "The AI has reached its daily limit. Try again tomorrow.";

export const MAX_PROMPT_LENGTH = 1000;
export const MAX_NODES = 30;
export const MAX_EDGES = 60;
const MAX_LABEL_LENGTH = 120;
export const MIN_CLUSTER_NOTES = 2;
export const MAX_CLUSTER_NOTES = 100;

export const diagramRequestSchema = z.object({
  prompt: z.string().trim().min(3).max(MAX_PROMPT_LENGTH),
});

export const clusterRequestSchema = z.object({
  note_ids: z
    .array(z.string().min(1).max(64))
    .min(MIN_CLUSTER_NOTES)
    .max(MAX_CLUSTER_NOTES)
    .transform((ids) => [...new Set(ids)])
    .refine((ids) => ids.length >= MIN_CLUSTER_NOTES),
});

/** What to look at most, optionally: "security", "scaling to a million users"... */
export const critiqueRequestSchema = z.object({
  focus: z.string().trim().max(MAX_FOCUS_LENGTH).default(""),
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
  kind: z.enum(JOB_KINDS),
  prompt: z.string().max(MAX_PROMPT_LENGTH),
  by: z.string().max(200),
  objects: z.array(z.looseObject({ id: z.string().min(1).max(64) })).min(1).max(200),
  /** Existing objects the run moves (the notes of a cluster run). */
  moves: z
    .array(z.object({ id: z.string().min(1).max(64), x: z.number().finite(), y: z.number().finite() }))
    .max(MAX_CLUSTER_NOTES)
    .default([]),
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
  /** Objects this run moved: where they were, and where it put them. */
  moved: Move[];
  undone: boolean;
}

export interface Move {
  id: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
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
 * Adds every object of a run, moves the objects it moves, and writes its record,
 * in ONE transaction, so others see the whole result at once. An object to move
 * that was deleted meanwhile is skipped. Applying the same run again changes nothing.
 */
export function applyAiRun(
  doc: Y.Doc,
  input: AiRunInput,
  origin?: unknown,
): { created: string[]; moved: string[]; alreadyApplied: boolean } {
  const run = aiRunInputSchema.parse(input);
  const existing = aiRunsOf(doc).get(run.runId);
  if (existing instanceof Y.Map) {
    const done = readRun(run.runId, existing);
    return { created: done?.created ?? [], moved: done?.moved.map((m) => m.id) ?? [], alreadyApplied: true };
  }

  // Check everything first: a Yjs transaction cannot be rolled back halfway.
  const objects = run.objects.map(({ id, ...fields }) => ({ id, fields: createObjectSchema.parse(fields) }));
  const ids = new Set<string>();
  for (const { id } of objects) {
    if (ids.has(id) || objectsOf(doc).has(id)) throw new InvalidObjectError(`Duplicate object id ${id}`);
    ids.add(id);
  }

  const moved: Move[] = [];
  doc.transact(() => {
    for (const { id, fields } of objects) createObject(doc, fields, origin, id);
    for (const { id, x, y } of run.moves) {
      const before = getObject(doc, id);
      if (!before || ids.has(id)) continue;
      const to = { x: Math.round(x), y: Math.round(y) };
      updateObject(doc, id, to, origin);
      moved.push({ id, from: { x: before.x, y: before.y }, to });
    }
    const record = new Y.Map<unknown>();
    record.set("kind", run.kind);
    record.set("prompt", run.prompt);
    record.set("by", run.by);
    record.set("at", Date.now());
    record.set("created", [...ids]);
    record.set("moved", moved);
    record.set("undone", false);
    aiRunsOf(doc).set(run.runId, record);
  }, origin);
  return { created: [...ids], moved: moved.map((m) => m.id), alreadyApplied: false };
}

/**
 * Deletes what the run made (whatever is still there), puts moved objects back
 * where they were, and marks the run undone. An object someone has moved since
 * stays where that person put it.
 */
export function undoAiRun(doc: Y.Doc, runId: string, origin?: unknown): boolean {
  const record = aiRunsOf(doc).get(runId);
  const run = record instanceof Y.Map ? readRun(runId, record) : undefined;
  if (!record || !run || run.undone) return false;
  const objects = objectsOf(doc);
  doc.transact(() => {
    for (const id of run.created) objects.delete(id);
    for (const { id, from, to } of run.moved) {
      const now = getObject(doc, id);
      if (now && now.x === to.x && now.y === to.y) updateObject(doc, id, from, origin);
    }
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
    moved: readMoves(record.get("moved")),
    undone: record.get("undone") === true,
  };
}

const point = z.object({ x: z.number(), y: z.number() });
const moveSchema = z.object({ id: z.string(), from: point, to: point });

/** Runs recorded before moves existed have none; a malformed entry is dropped. */
function readMoves(value: unknown): Move[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const move = moveSchema.safeParse(entry);
    return move.success ? [move.data] : [];
  });
}
