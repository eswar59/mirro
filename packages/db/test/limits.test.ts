import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, aiTokensToday, hitRateLimit, pruneRateLimits, recordAiUsage, schema } from "../src";
import { createTestDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());

/** Moves a counter's window into the past, as if time had passed. */
const age = (key: string, ms: number) =>
  db
    .update(schema.rateLimits)
    .set({ windowStart: sql`${schema.rateLimits.windowStart} - ${ms}::integer * interval '1 millisecond'` })
    .where(eq(schema.rateLimits.key, key));

describe("rate limits", () => {
  it("allows up to the limit, then refuses until the window has passed", async () => {
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await hitRateLimit(db, "a", 3, 60_000));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false, false]);
    expect(results[4]!.retryAfter).toBeGreaterThan(55);
    expect(results[4]!.retryAfter).toBeLessThanOrEqual(60);

    await age("a", 30_000);
    expect((await hitRateLimit(db, "a", 3, 60_000)).allowed).toBe(false);
    await age("a", 31_000);
    expect(await hitRateLimit(db, "a", 3, 60_000)).toMatchObject({ allowed: true });
  });

  it("keeps keys apart", async () => {
    await hitRateLimit(db, "b", 1, 60_000);
    expect((await hitRateLimit(db, "b", 1, 60_000)).allowed).toBe(false);
    expect((await hitRateLimit(db, "c", 1, 60_000)).allowed).toBe(true);
  });

  it("counts every one of many attempts made at the same moment", async () => {
    const hits = await Promise.all(Array.from({ length: 20 }, () => hitRateLimit(db, "burst", 5, 60_000)));
    expect(hits.filter((h) => h.allowed)).toHaveLength(5);
  });

  it("forgets counters whose window ended long ago", async () => {
    await hitRateLimit(db, "old", 1, 1_000);
    await age("old", 2 * 24 * 60 * 60_000);
    expect(await pruneRateLimits(db)).toBeGreaterThanOrEqual(1);
    expect((await hitRateLimit(db, "old", 1, 1_000)).allowed).toBe(true);
  });
});

describe("AI usage", () => {
  it("adds up today's tokens", async () => {
    expect(await aiTokensToday(db)).toBe(0);
    await recordAiUsage(db, { inputTokens: 1000, outputTokens: 200 });
    await recordAiUsage(db, { inputTokens: 50, outputTokens: 5 });
    expect(await aiTokensToday(db)).toBe(1255);
    const [row] = await db.select().from(schema.aiUsage);
    expect(row).toMatchObject({ inputTokens: 1050, outputTokens: 205, calls: 2 });
  });

  it("starts each UTC day from zero", async () => {
    await db.update(schema.aiUsage).set({ day: sql`${schema.aiUsage.day} - 1` });
    expect(await aiTokensToday(db)).toBe(0);
  });
});
