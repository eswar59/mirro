import { eq, sql } from "drizzle-orm";
import type { Db } from "./client";
import { aiUsage, rateLimits } from "./schema";

export interface Hit {
  allowed: boolean;
  /** Seconds until the window starts again. */
  retryAfter: number;
}

/**
 * Counts one attempt for `key` and says whether it is within `limit` per `windowMs`.
 * One statement, so two requests at the same moment cannot both slip through.
 * The window is fixed: it starts with the first attempt and does not move with later ones.
 */
export async function hitRateLimit(db: Db, key: string, limit: number, windowMs: number): Promise<Hit> {
  const window = sql`${Math.round(windowMs)}::integer * interval '1 millisecond'`;
  const expired = sql`${rateLimits.windowStart} <= now() - ${window}`;
  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart: sql`now()`, count: 1 })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${expired} then 1 else ${rateLimits.count} + 1 end`,
        windowStart: sql`case when ${expired} then now() else ${rateLimits.windowStart} end`,
      },
    })
    .returning({
      count: rateLimits.count,
      retryAfter: sql<number>`greatest(1, ceil(extract(epoch from (${rateLimits.windowStart} + ${window} - now()))))::integer`,
    });
  return { allowed: row!.count <= limit, retryAfter: Number(row!.retryAfter) };
}

/** Counters whose window ended long ago. Safe to call any time. */
export async function pruneRateLimits(db: Db, olderThanMs = 24 * 60 * 60_000): Promise<number> {
  const rows = await db
    .delete(rateLimits)
    .where(sql`${rateLimits.windowStart} < now() - ${Math.round(olderThanMs)}::integer * interval '1 millisecond'`)
    .returning({ key: rateLimits.key });
  return rows.length;
}

const today = sql`(now() at time zone 'utc')::date`;

/** Adds one AI call's tokens to today's total. */
export async function recordAiUsage(db: Db, usage: { inputTokens: number; outputTokens: number }): Promise<void> {
  await db
    .insert(aiUsage)
    .values({ day: today, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, calls: 1 })
    .onConflictDoUpdate({
      target: aiUsage.day,
      set: {
        inputTokens: sql`${aiUsage.inputTokens} + ${usage.inputTokens}`,
        outputTokens: sql`${aiUsage.outputTokens} + ${usage.outputTokens}`,
        calls: sql`${aiUsage.calls} + 1`,
      },
    });
}

/** Tokens used so far today (UTC), input and output together. */
export async function aiTokensToday(db: Db): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`${aiUsage.inputTokens} + ${aiUsage.outputTokens}` })
    .from(aiUsage)
    .where(eq(aiUsage.day, today));
  return Number(row?.total ?? 0);
}
