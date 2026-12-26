import { type Db, aiTokensToday, hitRateLimit } from "@mirro/db";

export interface Limit {
  limit: number;
  windowMs: number;
}

const MINUTE = 60_000;

/**
 * How often each thing may happen. The REST object endpoints and the board's
 * WebSocket are not limited: they are the eval flow, and edits are cheap.
 */
export const LIMITS = {
  /** Guessing one account's password. Counts every attempt, right or wrong. */
  loginPerEmail: { limit: 10, windowMs: 15 * MINUTE },
  loginPerIp: { limit: 50, windowMs: 15 * MINUTE },
  signupPerIp: { limit: 10, windowMs: 60 * MINUTE },
  /** Each eval session makes a workspace, a board and four users. Generous, but not endless. */
  evalPerIp: { limit: 100, windowMs: 10 * MINUTE },
  aiJobsPerUser: { limit: 30, windowMs: 60 * MINUTE },
} satisfies Record<string, Limit>;

export type Limits = typeof LIMITS;

/**
 * The client's address, only when a proxy we trust put it there. The proxy adds
 * the address it saw to the END of X-Forwarded-For; anything before it came from
 * the client and could be made up. Without a trusted proxy we cannot know.
 */
export function clientIp(request: Request, trustProxy: boolean): string | null {
  if (!trustProxy) return null;
  const hops = (request.headers.get("x-forwarded-for") ?? "").split(",").map((hop) => hop.trim());
  return hops.filter(Boolean).at(-1) ?? null;
}

const inWords = (seconds: number) =>
  seconds < 60 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minute${seconds > 60 ? "s" : ""}`;

export function tooMany(retryAfter: number, what = "Too many attempts"): Response {
  return Response.json(
    { error: `${what}. Try again in ${inWords(retryAfter)}.` },
    { status: 429, headers: { "retry-after": String(retryAfter) } },
  );
}

/**
 * Counts one attempt against each rule whose key is known (an IP may not be).
 * Returns a 429 Response for the first rule that is over its limit, or null.
 */
export async function checkLimits(
  db: Db,
  rules: { key: string | null; limit: Limit }[],
  what?: string,
): Promise<Response | null> {
  for (const { key, limit } of rules) {
    if (!key) continue;
    const hit = await hitRateLimit(db, key, limit.limit, limit.windowMs);
    if (!hit.allowed) return tooMany(hit.retryAfter, what);
  }
  return null;
}

/** Refuses new AI work once today's tokens reach the limit. */
export async function aiBudgetLeft(db: Db, dailyTokenLimit: number): Promise<boolean> {
  return (await aiTokensToday(db)) < dailyTokenLimit;
}
