import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Db,
  claimJob,
  countActiveJobs,
  createEvalBoard,
  enqueueJob,
  failJob,
  finishJob,
  getJob,
  markApplying,
  retryJobLater,
  schema,
} from "../src";
import { createTestDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;
let boardId: string;
let userId: string;

const STALE = 60_000;
const enqueue = (prompt = "a diagram") => enqueueJob(db, { boardId, userId, kind: "diagram", prompt });
const result = { objectIds: ["a"], bounds: { x: 0, y: 0, w: 1, h: 1 } };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());
beforeEach(async () => {
  await db.delete(schema.aiJobs);
  const board = await createEvalBoard(db);
  boardId = board.boardId;
  userId = board.userIds.editor;
});

describe("AI job queue", () => {
  it("hands out jobs oldest first and marks them generating", async () => {
    const first = await enqueue("first");
    await enqueue("second");
    const claimed = await claimJob(db, STALE);
    expect(claimed).toMatchObject({ id: first.id, status: "generating", attempts: 1 });
    expect(claimed?.claimToken).toEqual(expect.any(String));
    expect((await claimJob(db, STALE))?.prompt).toBe("second");
    expect(await claimJob(db, STALE)).toBeNull();
  });

  it("never gives the same job to two workers", async () => {
    const jobs = await Promise.all(Array.from({ length: 5 }, (_, i) => enqueue(`job ${i}`)));
    const claims = await Promise.all(Array.from({ length: 10 }, () => claimJob(db, STALE)));
    const ids = claims.filter((c) => c !== null).map((c) => c.id);
    expect(ids.sort()).toEqual(jobs.map((j) => j.id).sort());
  });

  it("lets another worker take over a job whose worker went quiet", async () => {
    const job = await enqueue();
    const stuck = (await claimJob(db, STALE))!;
    expect(await claimJob(db, STALE)).toBeNull();
    await db
      .update(schema.aiJobs)
      .set({ claimedAt: sql`now() - interval '2 minutes'` })
      .where(eq(schema.aiJobs.id, job.id));

    const taken = (await claimJob(db, STALE))!;
    expect(taken).toMatchObject({ id: job.id, attempts: 2 });
    // The old worker's claim is no longer valid: whatever it writes is ignored.
    expect(await finishJob(db, stuck, result)).toBe(false);
    expect(await finishJob(db, taken, result)).toBe(true);
    expect(await getJob(db, job.id)).toMatchObject({ status: "done", result, claimToken: null });
  });

  it("waits before a retry and counts only active jobs", async () => {
    await enqueue();
    const job = (await claimJob(db, STALE))!;
    expect(await markApplying(db, job)).toBe(true);
    expect(await countActiveJobs(db, boardId)).toBe(1);

    expect(await retryJobLater(db, job, 60_000)).toBe(true);
    expect(await claimJob(db, STALE)).toBeNull();
    await db.update(schema.aiJobs).set({ runAfter: sql`now()` });
    const again = (await claimJob(db, STALE))!;
    expect(again.attempts).toBe(2);

    expect(await failJob(db, again, "no")).toBe(true);
    expect(await countActiveJobs(db, boardId)).toBe(0);
  });

  it("deletes a board's jobs with the board", async () => {
    const job = await enqueue();
    await db.delete(schema.boards).where(eq(schema.boards.id, boardId));
    expect(await getJob(db, job.id)).toBeUndefined();
  });
});
