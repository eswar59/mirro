import { type Db, listWorkspaces } from "@mirro/db";
import { createTestDb } from "@mirro/db/testing";
import { startSyncServer } from "@mirro/sync/server";
import { BoardClient } from "@mirro/sync-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AccountsApi, createAccountsApi } from "../src/server/accounts";
import { safeNext } from "../src/server/session";

const authSecret = "a".repeat(32);
const internalSecret = "i".repeat(32);

let db: Db;
let closeDb: () => Promise<void>;
let server: Awaited<ReturnType<typeof startSyncServer>>;
let api: AccountsApi;
let n = 0;

beforeAll(async () => {
  ({ db, close: closeDb } = await createTestDb());
  server = await startSyncServer({ db, authSecret, internalSecret, port: 0 });
  api = createAccountsApi({
    db,
    authSecret,
    internalSecret,
    syncHttpUrl: `http://localhost:${server.port}`,
    evalHooks: false,
  });
});
afterAll(async () => {
  await server.close();
  await closeDb();
});

/** A request as the browser sends it: the session cookie, and JSON unless told otherwise. */
function request(cookie: string | null, method = "GET", body?: unknown, url = "http://web/") {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;

interface Person {
  cookie: string;
  userId: string;
  email: string;
  workspaceId: string;
}
async function signUp(name: string): Promise<Person> {
  const email = `${name.toLowerCase()}${++n}@example.com`;
  const response = await api.signup(request(null, "POST", { name, email, password: "long enough" }));
  expect(response.status).toBe(201);
  const { user } = (await response.json()) as { user: { id: string } };
  const [workspace] = await listWorkspaces(db, user.id);
  return { cookie: cookieOf(response), userId: user.id, email, workspaceId: workspace!.id };
}

describe("signup and login", () => {
  it("sets an HttpOnly, SameSite cookie, Secure only over HTTPS", async () => {
    const plain = await api.signup(request(null, "POST", { name: "A", email: "a@x.io", password: "long enough" }));
    expect(plain.headers.get("set-cookie")).toMatch(/^mirro_session=[\w.-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=604800$/);
    const https = await api.login(
      request(null, "POST", { email: "a@x.io", password: "long enough" }, "https://mirro.example/"),
    );
    expect(https.headers.get("set-cookie")).toMatch(/; Secure$/);
  });

  it("refuses short passwords, bad emails and a second account for one email", async () => {
    const signup = (body: object) => api.signup(request(null, "POST", body));
    expect((await signup({ name: "B", email: "b@x.io", password: "short" })).status).toBe(400);
    expect((await signup({ name: "B", email: "not an email", password: "long enough" })).status).toBe(400);
    expect((await signup({ name: "B", email: "B@X.io", password: "long enough" })).status).toBe(201);
    expect((await signup({ name: "B2", email: "b@x.io ", password: "long enough" })).status).toBe(409);
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    await signUp("Cy");
    const login = (email: string, password: string) => api.login(request(null, "POST", { email, password }));
    const wrong = await login(`cy${n}@example.com`, "wrong password");
    const unknown = await login("nobody@example.com", "long enough");
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(await wrong.json()).toEqual(await unknown.json());
    expect((await login(`CY${n}@EXAMPLE.COM`, "long enough")).status).toBe(200);
  });

  it("refuses a cookie-authorised change that is not JSON (cross-site form)", async () => {
    const ana = await signUp("Ana");
    const form = new Request("http://web/", {
      method: "POST",
      headers: { cookie: ana.cookie, "content-type": "text/plain" },
      body: '{"name":"evil"}',
    });
    expect((await api.createWorkspace(form)).status).toBe(415);
    expect((await api.createWorkspace(request(null, "POST", { name: "x" }))).status).toBe(401);
  });

  it("logs out by expiring the cookie", () => {
    expect(api.logout(request(null, "POST")).headers.get("set-cookie")).toMatch(/^mirro_session=; .*Max-Age=0/);
  });

  it("only follows ?next= to pages on this site", () => {
    expect(safeNext("/board/1")).toBe("/board/1");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "", null]) {
      expect(safeNext(bad)).toBe("/boards");
    }
  });
});

describe("workspaces and roles", () => {
  it("lets only an owner invite and change roles, and keeps the last owner", async () => {
    const [ana, ben] = [await signUp("Ana"), await signUp("Ben")];
    const members = `${ana.workspaceId}`;
    const invite = (who: Person, email: string, role: string) =>
      api.invite(request(who.cookie, "POST", { email, role }), members);

    expect((await invite(ana, "nobody@example.com", "editor")).status).toBe(404);
    expect((await invite(ana, ben.email, "editor")).status).toBe(201);
    expect((await invite(ana, ben.email, "viewer")).status).toBe(409);

    expect((await api.changeRole(request(ben.cookie, "PATCH", { role: "owner" }), members, ben.userId)).status).toBe(403);
    expect((await api.changeRole(request(ana.cookie, "PATCH", { role: "editor" }), members, ana.userId)).status).toBe(409);
    expect((await api.removeMember(request(ana.cookie, "DELETE"), members, ana.userId)).status).toBe(409);

    const board = await api.createBoard(request(ben.cookie, "POST", { title: "Ben's plan" }), members);
    expect(board.status).toBe(201);
    expect((await api.changeRole(request(ana.cookie, "PATCH", { role: "viewer" }), members, ben.userId)).status).toBe(200);
    expect((await api.createBoard(request(ben.cookie, "POST", { title: "Nope" }), members)).status).toBe(403);

    // Anyone may leave.
    expect((await api.removeMember(request(ben.cookie, "DELETE"), members, ben.userId)).status).toBe(204);
    expect((await api.listMembers(request(ben.cookie), members)).status).toBe(404);
  });
});

describe("share links", () => {
  async function boardOf(owner: Person) {
    const response = await api.createBoard(request(owner.cookie, "POST", { title: "Plan" }), owner.workspaceId);
    return ((await response.json()) as { board_id: string }).board_id;
  }
  const tokenFrom = (path: string) => path.replace("/join/", "");

  it("joins with the link's role, and a revoked link stops working", async () => {
    const [ana, ben, cy] = [await signUp("Ana"), await signUp("Ben"), await signUp("Cy")];
    const boardId = await boardOf(ana);
    expect((await api.createLink(request(ben.cookie, "POST", { role: "editor" }), boardId)).status).toBe(403);

    const created = await api.createLink(request(ana.cookie, "POST", { role: "commenter" }), boardId);
    expect(created.status).toBe(201);
    const link = (await created.json()) as { id: string; path: string };
    const redeem = (who: Person) => api.redeemLink(request(who.cookie, "POST", { token: tokenFrom(link.path) }));

    expect(await (await redeem(ben)).json()).toEqual({ board_id: boardId, role: "commenter" });
    const sharing = (await (await api.listSharing(request(ana.cookie), boardId)).json()) as {
      links: unknown[];
      members: { name: string; role: string }[];
    };
    expect(sharing.links).toHaveLength(1);
    expect(sharing.members).toEqual([expect.objectContaining({ name: "Ben", role: "commenter" })]);
    expect(JSON.stringify(sharing)).not.toContain(tokenFrom(link.path));

    expect((await api.revokeLink(request(ana.cookie, "DELETE"), boardId, link.id)).status).toBe(204);
    expect((await redeem(cy)).status).toBe(404);
  });

  it("applies a downgrade to a connection that is already open", async () => {
    const [ana, ben] = [await signUp("Ana"), await signUp("Ben")];
    const boardId = await boardOf(ana);
    const link = (await (await api.createLink(request(ana.cookie, "POST", { role: "editor" }), boardId)).json()) as {
      path: string;
    };
    await api.redeemLink(request(ben.cookie, "POST", { token: tokenFrom(link.path) }));

    const client = new BoardClient({
      url: `ws://localhost:${server.port}`,
      boardId,
      token: await api.connectToken(ben.userId),
    });
    try {
      client.connect();
      await vi.waitFor(() => expect(client.state.me?.role).toBe("editor"));
      const changed = await api.changeBoardMember(request(ana.cookie, "PATCH", { role: "viewer" }), boardId, ben.userId);
      expect(changed.status).toBe(200);
      await vi.waitFor(() => expect(client.state.me?.role).toBe("viewer"));

      await api.removeBoardMember(request(ana.cookie, "DELETE"), boardId, ben.userId);
      await vi.waitFor(() => expect(client.state.connection).toBe("denied"));
    } finally {
      client.destroy();
    }
  });
});
