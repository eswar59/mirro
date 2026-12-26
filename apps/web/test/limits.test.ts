import { type Db, recordAiUsage } from "@mirro/db";
import { createTestDb } from "@mirro/db/testing";
import { DAILY_AI_LIMIT_REACHED } from "@mirro/shared";
import { startSyncServer } from "@mirro/sync/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccountsApi } from "../src/server/accounts";
import { type ApiDeps, createApi } from "../src/server/api";
import { clientIp, tooMany } from "../src/server/limits";

let db: Db;
let closeDb: () => Promise<void>;
let server: Awaited<ReturnType<typeof startSyncServer>>;
let n = 0;

const authSecret = "a".repeat(32);
const internalSecret = "i".repeat(32);
const deps = (overrides: Partial<ApiDeps> = {}): ApiDeps => ({
  db,
  authSecret,
  internalSecret,
  syncHttpUrl: `http://localhost:${server.port}`,
  evalHooks: true,
  ...overrides,
});

beforeAll(async () => {
  ({ db, close: closeDb } = await createTestDb());
  server = await startSyncServer({ db, authSecret, internalSecret, port: 0 });
});
afterAll(async () => {
  await server.close();
  await closeDb();
});

function request(method: string, body?: unknown, headers: Record<string, string> = {}) {
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request("http://web/", { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const from = (ip: string) => ({ "x-forwarded-for": `203.0.113.7, ${ip}` });
const uniqueIp = () => `198.51.100.${++n}`;
const uniqueEmail = () => `person${++n}@example.com`;

describe("clientIp", () => {
  const withHeader = (value: string) => new Request("http://web/", { headers: { "x-forwarded-for": value } });

  it("takes the last hop, which our proxy added", () => {
    expect(clientIp(withHeader("1.1.1.1, 2.2.2.2 , 3.3.3.3"), true)).toBe("3.3.3.3");
    expect(clientIp(withHeader("4.4.4.4"), true)).toBe("4.4.4.4");
  });

  it("knows nothing without a trusted proxy or a header", () => {
    expect(clientIp(withHeader("1.1.1.1"), false)).toBeNull();
    expect(clientIp(new Request("http://web/"), true)).toBeNull();
    expect(clientIp(withHeader(" , "), true)).toBeNull();
  });
});

describe("tooMany", () => {
  it("says when to try again, in the header and in words", async () => {
    const response = tooMany(90, "Too many login attempts");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("90");
    expect(await response.json()).toEqual({ error: "Too many login attempts. Try again in 2 minutes." });
    expect(((await tooMany(60).json()) as { error: string }).error).toBe("Too many attempts. Try again in 1 minute.");
    expect(((await tooMany(5).json()) as { error: string }).error).toBe("Too many attempts. Try again in 5 seconds.");
  });
});

describe("login and signup limits", () => {
  it("stops guessing one account's password, even when the guess is right", async () => {
    const accounts = createAccountsApi(deps({ limits: { loginPerEmail: { limit: 3, windowMs: 60_000 } } }));
    const email = uniqueEmail();
    expect((await accounts.signup(request("POST", { name: "A", email, password: "long enough" }))).status).toBe(201);
    const login = (password: string, as = email) => accounts.login(request("POST", { email: as, password }));

    expect((await login("wrong one")).status).toBe(401);
    expect((await login("wrong two")).status).toBe(401);
    expect((await login("long enough")).status).toBe(200);
    const refused = await login("long enough", email.toUpperCase());
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(50);
    expect(((await refused.json()) as { error: string }).error).toMatch(/^Too many login attempts\. Try again in/);

    expect((await login("anything", uniqueEmail())).status).toBe(401);
  });

  it("limits one address across many accounts, but only behind a trusted proxy", async () => {
    const limits = { loginPerIp: { limit: 2, windowMs: 60_000 } };
    const ip = uniqueIp();
    const attempt = (api: ReturnType<typeof createAccountsApi>, headers: Record<string, string>) =>
      api.login(request("POST", { email: uniqueEmail(), password: "long enough" }, headers));

    const open = createAccountsApi(deps({ limits }));
    for (let i = 0; i < 4; i++) expect((await attempt(open, from(ip))).status).toBe(401);

    const proxied = createAccountsApi(deps({ limits, trustProxy: true }));
    expect((await attempt(proxied, from(ip))).status).toBe(401);
    expect((await attempt(proxied, from(ip))).status).toBe(401);
    expect((await attempt(proxied, from(ip))).status).toBe(429);
    // A made-up first hop does not help: the proxy's hop is the same.
    expect((await attempt(proxied, { "x-forwarded-for": `10.0.0.${++n}, ${ip}` })).status).toBe(429);
    expect((await attempt(proxied, from(uniqueIp()))).status).toBe(401);
  });

  it("limits sign-ups from one address", async () => {
    const accounts = createAccountsApi(deps({ trustProxy: true, limits: { signupPerIp: { limit: 2, windowMs: 60_000 } } }));
    const ip = uniqueIp();
    const signup = (at: string) =>
      accounts.signup(request("POST", { name: "S", email: uniqueEmail(), password: "long enough" }, from(at)));
    expect((await signup(ip)).status).toBe(201);
    expect((await signup(ip)).status).toBe(201);
    const refused = await signup(ip);
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toMatch(/^Too many sign-ups\./);
    expect((await signup(uniqueIp())).status).toBe(201);
  });
});

interface Session {
  board_id: string;
  owner_token: string;
  editor_token: string;
}

describe("eval flow", () => {
  it("limits eval sessions per address behind a proxy", async () => {
    const api = createApi(deps({ trustProxy: true, limits: { evalPerIp: { limit: 2, windowMs: 60_000 } } }));
    const ip = uniqueIp();
    expect((await api.createEvalSession(request("POST", undefined, from(ip)))).status).toBe(201);
    expect((await api.createEvalSession(request("POST", undefined, from(ip)))).status).toBe(201);
    expect((await api.createEvalSession(request("POST", undefined, from(ip)))).status).toBe(429);
    expect((await api.createEvalSession(request("POST", undefined, from(uniqueIp())))).status).toBe(201);
  });

  it("is not blocked by the limits: many sessions and hundreds of writes from one address", async () => {
    const api = createApi(deps({ trustProxy: true }));
    const ip = uniqueIp();
    const sessions: Session[] = [];
    for (let i = 0; i < 20; i++) {
      const response = await api.createEvalSession(request("POST", undefined, from(ip)));
      expect(response.status).toBe(201);
      sessions.push((await response.json()) as Session);
    }
    const { board_id, editor_token } = sessions.at(-1)!;
    const auth = { ...from(ip), authorization: `Bearer ${editor_token}` };
    const statuses: number[] = [];
    for (let i = 0; i < 150; i++) {
      const body = { type: "sticky", x: i, y: 0, w: 100, h: 80, z: i, text: `note ${i}` };
      const created = await api.createObject(request("POST", body, { ...auth }), board_id);
      statuses.push(created.status);
      const { id } = (await created.json()) as { id: string };
      statuses.push((await api.updateObject(request("PATCH", { x: i + 1 }, { ...auth }), board_id, id)).status);
    }
    expect(statuses.every((status) => status === 200 || status === 201)).toBe(true);
    const listed = await api.listObjects(request("GET", undefined, { ...auth }), board_id);
    expect(((await listed.json()) as { objects: unknown[] }).objects).toHaveLength(150);
  }, 30_000);
});

describe("AI limits", () => {
  const prompt = { prompt: "draw a small shop" };

  it("limits how often one person asks the AI, not the people next to them", async () => {
    const api = createApi(deps({ limits: { aiJobsPerUser: { limit: 2, windowMs: 60_000 } } }));
    const session = (await (await api.createEvalSession(request("POST"))).json()) as Session;
    const ask = (token: string) =>
      api.createDiagramJob(request("POST", prompt, { authorization: `Bearer ${token}` }), session.board_id);

    expect((await ask(session.editor_token)).status).toBe(202);
    expect((await ask(session.editor_token)).status).toBe(202);
    const refused = await ask(session.editor_token);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).not.toBeNull();
    expect(((await refused.json()) as { error: string }).error).toMatch(/^You have asked the AI for a lot this hour\./);
    expect((await ask(session.owner_token)).status).toBe(202);
  });

  it("stops queueing AI work once the day's tokens are spent", async () => {
    const api = createApi(deps({ aiDailyTokenLimit: 1_000 }));
    const ask = async () => {
      const session = (await (await api.createEvalSession(request("POST"))).json()) as Session;
      const headers = { authorization: `Bearer ${session.editor_token}` };
      return {
        diagram: await api.createDiagramJob(request("POST", prompt, { ...headers }), session.board_id),
        summary: await api.createSummaryJob(request("POST", {}, { ...headers }), session.board_id),
      };
    };

    await recordAiUsage(db, { inputTokens: 600, outputTokens: 399 });
    expect((await ask()).diagram.status).toBe(202);

    await recordAiUsage(db, { inputTokens: 1, outputTokens: 0 });
    const { diagram, summary } = await ask();
    for (const refused of [diagram, summary]) {
      expect(refused.status).toBe(429);
      expect(((await refused.json()) as { error: string }).error).toBe(DAILY_AI_LIMIT_REACHED);
    }
  });
});
