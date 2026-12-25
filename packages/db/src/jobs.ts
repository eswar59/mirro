import type { JobKind } from "@mirro/shared";
import { and, asc, eq, inArray, lt, lte, or, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { Db } from "./client";
import { type JobInput, type JobResult, aiJobs, commentThreads, comments } from "./schema";

export type AiJob = typeof aiJobs.$inferSelect;
/** What a worker holds after claiming a job. */
export type Claim = Pick<AiJob, "id" | "claimToken">;

const ACTIVE = ["queued", "generating", "applying"] as const;
const milliseconds = (ms: number) => sql`${Math.round(ms)}::integer * interval '1 millisecond'`;

export async function enqueueJob(
  db: Db,
  job: { boardId: string; userId: string; kind: JobKind; prompt: string; input?: JobInput },
): Promise<AiJob> {
  const [row] = await db.insert(aiJobs).values(job).returning();
  return row!;
}

export async function getJob(db: Db, id: string): Promise<AiJob | undefined> {
  const [row] = await db.select().from(aiJobs).where(eq(aiJobs.id, id));
  return row;
}

export function countActiveJobs(db: Db, boardId: string): Promise<number> {
  return db.$count(aiJobs, and(eq(aiJobs.boardId, boardId), inArray(aiJobs.status, ACTIVE)));
}

/**
 * Takes the oldest job that is ready, or one whose worker went quiet for
 * staleAfterMs (it probably crashed). SKIP LOCKED makes two workers that ask at
 * the same moment take different rows instead of waiting for each other.
 */
export async function claimJob(db: Db, staleAfterMs: number): Promise<AiJob | null> {
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: aiJobs.id })
      .from(aiJobs)
      .where(
        and(
          lte(aiJobs.runAfter, sql`now()`),
          or(
            eq(aiJobs.status, "queued"),
            and(
              inArray(aiJobs.status, ["generating", "applying"]),
              lt(aiJobs.claimedAt, sql`now() - ${milliseconds(staleAfterMs)}`),
            ),
          ),
        ),
      )
      .orderBy(asc(aiJobs.createdAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) return null;
    const [job] = await tx
      .update(aiJobs)
      .set({
        status: "generating",
        attempts: sql`${aiJobs.attempts} + 1`,
        claimToken: crypto.randomUUID(),
        claimedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(eq(aiJobs.id, next.id))
      .returning();
    return job ?? null;
  });
}

/** Writes only while the claim is still ours. Returns false if another worker took over. */
async function updateClaimed(
  db: Db,
  claim: Claim,
  values: PgUpdateSetSource<typeof aiJobs>,
): Promise<boolean> {
  const rows = await db
    .update(aiJobs)
    .set({ ...values, updatedAt: sql`now()` })
    .where(and(eq(aiJobs.id, claim.id), eq(aiJobs.claimToken, claim.claimToken ?? "")))
    .returning({ id: aiJobs.id });
  return rows.length > 0;
}

export const markApplying = (db: Db, claim: Claim) =>
  updateClaimed(db, claim, { status: "applying", claimedAt: sql`now()` });

export const finishJob = (db: Db, claim: Claim, result: JobResult) =>
  updateClaimed(db, claim, { status: "done", result, error: null, claimToken: null });

export const failJob = (db: Db, claim: Claim, error: string) =>
  updateClaimed(db, claim, { status: "failed", error, claimToken: null });

export const retryJobLater = (db: Db, claim: Claim, delayMs: number) =>
  updateClaimed(db, claim, {
    status: "queued",
    claimToken: null,
    runAfter: sql`now() + ${milliseconds(delayMs)}`,
  });

export interface AiComment {
  objectId: string;
  body: string;
}

/**
 * Finishes a critique: one comment thread per finding, written by the AI, and
 * the job marked done, in one transaction. Only while the claim is still ours,
 * so a retry or a second worker can never post the same critique twice.
 */
export async function finishCritique(
  db: Db,
  claim: Claim & Pick<AiJob, "boardId">,
  findings: readonly AiComment[],
  result: JobResult,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const finished = await updateClaimed(tx, claim, { status: "done", result, error: null, claimToken: null });
    if (!finished || findings.length === 0) return finished;
    const threads = await tx
      .insert(commentThreads)
      .values(findings.map((f) => ({ boardId: claim.boardId, objectId: f.objectId })))
      .returning({ id: commentThreads.id });
    await tx.insert(comments).values(
      findings.map((f, i) => ({ threadId: threads[i]!.id, authorId: null, aiJobId: claim.id, body: f.body })),
    );
    return true;
  });
}
