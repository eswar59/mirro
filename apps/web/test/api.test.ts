import { type Db, claimJob, finishCritique, getJob } from "@mirro/db";
import { createTestDb } from "@mirro/db/testing";
import { type BoardObject, getObject, listObjects } from "@mirro/shared";
import { startSyncServer } from "@mirro/sync/server";
import { BoardClient } from "@mirro/sync-client";
import * as Y from "yjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Api, MAX_ACTIVE_JOBS, createApi } from "../src/server/api";
import { type CommentsApi, createCommentsApi } from "../src/server/comments";
import { type VersionsApi, createVersionsApi } from "../src/server/versions";

const authSecret = "a".repeat(32);
const internalSecret = "i".repeat(32);

interface Session {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

let db: Db;
let closeDb: () => Promise<void>;
let server: Awaited<ReturnType<typeof startSyncServer>>;
let api: Api;
let comments: CommentsApi;
let versions: VersionsApi;
let session: Session;

const makeApi = (overrides = {}) =>
  createApi({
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
  api = makeApi();
  versions = createVersionsApi({
    db,
    authSecret,
    internalSecret,
    syncHttpUrl: `http://localhost:${server.port}`,
    evalHooks: true,
  });
  comments = createCommentsApi({
    db,
    authSecret,
    internalSecret,
    syncHttpUrl: `http://localhost:${server.port}`,
    evalHooks: true,
  });
});
afterAll(async () => {
  await server.close();
  await closeDb();
});
beforeEach(async () => {
  session = (await (await api.createEvalSession(request(null, "POST"))).json()) as Session;
});

function request(token: string | null, method = "GET", body?: unknown): Request {
  return new Request("http://web/", {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: typeof body === "string" || body === undefined ? body : JSON.stringify(body),
  });
}
const create = (body: unknown, token: string | null = session.editor_token) =>
  api.createObject(request(token, "POST", body), session.board_id);
const patch = (id: string, body: unknown, token = session.editor_token) =>
  api.updateObject(request(token, "PATCH", body), session.board_id, id);
const list = async (token = session.viewer_token) => {
  const response = await api.listObjects(request(token), session.board_id);
  return ((await response.json()) as { objects: BoardObject[] }).objects;
};
const newId = async (body: unknown) => ((await (await create(body)).json()) as { id: string }).id;

const sticky = { type: "sticky", x: 1, y: 2, w: 100, h: 80, z: 1, text: "hi" };

describe("eval session", () => {
  it("returns exactly the keys in the brief", async () => {
    expect(Object.keys(session).sort()).toEqual([
      "board_id",
      "commenter_token",
      "editor_token",
      "owner_token",
      "viewer_token",
    ]);
  });

  it("does not exist when the flag is off", async () => {
    expect((await makeApi({ evalHooks: false }).createEvalSession(request(null, "POST"))).status).toBe(404);
  });
});

describe("board in the page", () => {
  it("gives the board to anyone who may read it, and nothing to anyone else", async () => {
    await create(sticky);
    const state = await api.boardState(session.viewer_token, session.board_id);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Buffer.from(state!, "base64"));
    expect(listObjects(copy).map((o) => o.text)).toEqual(["hi"]);

    const other = (await (await api.createEvalSession(request(null, "POST"))).json()) as Session;
    expect(await api.boardState(other.owner_token, session.board_id)).toBeNull();
    expect(await api.boardState("forged", session.board_id)).toBeNull();
    expect(await api.boardState(null, session.board_id)).toBeNull();
    expect(await api.boardState(session.viewer_token, "no-such-board")).toBeNull();
  });

  it("sends the page without the board when the sync server does not answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const offline = makeApi({ syncHttpUrl: "http://localhost:1" });
    expect(await offline.boardState(session.viewer_token, session.board_id)).toBeNull();
  });
});

describe("objects", () => {
  it("creates, lists and updates", async () => {
    const response = await create(sticky);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { id: string };
    expect(body).toEqual({ id: expect.any(String) });
    expect(await list()).toEqual([{ id: body.id, ...sticky }]);

    expect((await patch(body.id, { x: 50, text: "bye" })).status).toBe(200);
    expect(await list()).toEqual([{ id: body.id, ...sticky, x: 50, text: "bye" }]);
  });

  it("enforces roles", async () => {
    const id = await newId(sticky);
    for (const token of [session.owner_token, session.editor_token]) {
      expect((await create(sticky, token)).status).toBe(201);
      expect((await patch(id, { x: 9 }, token)).status).toBe(200);
    }
    for (const token of [session.commenter_token, session.viewer_token]) {
      expect((await create(sticky, token)).status).toBe(403);
      expect((await patch(id, { x: 666 }, token)).status).toBe(403);
      expect((await api.listObjects(request(token), session.board_id)).status).toBe(200);
    }
    expect((await list()).find((o) => o.id === id)?.x).toBe(9);
  });

  it("answers 401, 403, 404 and 400 in the right cases", async () => {
    const id = await newId(sticky);
    const other = (await (await api.createEvalSession(request(null, "POST"))).json()) as Session;
    expect((await create(sticky, null)).status).toBe(401);
    expect((await create(sticky, "forged")).status).toBe(401);
    expect((await create(sticky, other.owner_token)).status).toBe(403);
    expect((await patch("missing", { x: 1 })).status).toBe(404);
    expect((await create({ ...sticky, type: "blob" })).status).toBe(400);
    expect((await create("not json")).status).toBe(400);
    expect((await patch(id, { x: "far" })).status).toBe(400);
    expect((await patch(id, { w: -5 })).status).toBe(400);
  });

  it("answers 503 when the sync server is down", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = makeApi({ syncHttpUrl: "http://localhost:1" });
    const response = await broken.listObjects(request(session.viewer_token), session.board_id);
    expect(response.status).toBe(503);
    error.mockRestore();
  });
});

describe("many users at once", () => {
  it("keeps all of 100 parallel creates", async () => {
    const tokens = [session.owner_token, session.editor_token];
    const responses = await Promise.all(
      Array.from({ length: 100 }, (_, i) => create({ ...sticky, text: `n${i}` }, tokens[i % 2])),
    );
    const ids = await Promise.all(
      responses.map(async (r) => ((await r.json()) as { id: string }).id),
    );
    expect(new Set(ids).size).toBe(100);
    expect(new Set((await list()).map((o) => o.id))).toEqual(new Set(ids));
  });

  it("keeps parallel patches to different fields", async () => {
    const id = await newId(sticky);
    const changes = [{ x: 11 }, { y: 22 }, { w: 333 }, { h: 444 }, { text: "new" }];
    await Promise.all(changes.map((change) => patch(id, change)));
    expect(await list()).toEqual([{ id, ...sticky, ...Object.assign({}, ...changes) }]);
  });

  it("shows REST writes live to a connected browser, and the reverse", async () => {
    const client = new BoardClient({
      url: `ws://localhost:${server.port}`,
      boardId: session.board_id,
      token: session.viewer_token,
    });
    try {
      client.connect();
      await vi.waitFor(() => expect(client.state.connection).toBe("online"));
      const id = await newId(sticky);
      await vi.waitFor(() => expect(getObject(client.doc, id)?.text).toBe("hi"));
      await patch(id, { text: "changed" });
      await vi.waitFor(() => expect(getObject(client.doc, id)?.text).toBe("changed"));
    } finally {
      client.destroy();
    }
  });
});

describe("AI diagram jobs", () => {
  const startJob = (body: unknown, token: string | null = session.editor_token) =>
    api.createDiagramJob(request(token, "POST", body), session.board_id);
  const readJob = (jobId: string, token = session.viewer_token, boardId = session.board_id) =>
    api.getAiJob(request(token), boardId, jobId);

  it("queues a job for an editor and lets everyone on the board follow it", async () => {
    const response = await startJob({ prompt: "draw the architecture of a URL shortener" });
    expect(response.status).toBe(202);
    const job = (await response.json()) as { job_id: string };
    expect(job).toEqual({ job_id: expect.any(String), kind: "diagram", status: "queued", error: null, result: null });
    expect((await readJob(job.job_id)).status).toBe(200);
  });

  it("does not let viewers or commenters start a job", async () => {
    for (const token of [session.viewer_token, session.commenter_token]) {
      expect((await startJob({ prompt: "a shop" }, token)).status).toBe(403);
    }
    expect((await startJob({ prompt: "a shop" }, null)).status).toBe(401);
  });

  it("checks the prompt and limits jobs per board", async () => {
    expect((await startJob({ prompt: "ab" })).status).toBe(400);
    expect((await startJob({ prompt: "x".repeat(1001) })).status).toBe(400);
    expect((await startJob("not json")).status).toBe(400);
    for (let i = 0; i < MAX_ACTIVE_JOBS; i++) expect((await startJob({ prompt: `job ${i}` })).status).toBe(202);
    expect((await startJob({ prompt: "one too many" })).status).toBe(429);
  });

  it("hides jobs of other boards", async () => {
    const job = (await (await startJob({ prompt: "a shop" })).json()) as { job_id: string };
    const other = (await (await api.createEvalSession(request(null, "POST"))).json()) as Session;
    expect((await readJob(job.job_id, other.viewer_token, other.board_id)).status).toBe(404);
    expect((await readJob("missing")).status).toBe(404);
  });
});

describe("AI cluster jobs", () => {
  const startCluster = (body: unknown, token: string | null = session.editor_token) =>
    api.createClusterJob(request(token, "POST", body), session.board_id);

  it("queues grouping for an editor, and the job says how many notes", async () => {
    const response = await startCluster({ note_ids: ["a", "b", "c", "a"] });
    expect(response.status).toBe(202);
    const job = (await response.json()) as { job_id: string; kind: string };
    expect(job).toMatchObject({ kind: "cluster", status: "queued" });
    const row = await getJob(db, job.job_id);
    expect(row).toMatchObject({ prompt: "Group 3 sticky notes", input: { noteIds: ["a", "b", "c"] } });
  });

  it("refuses viewers, and fewer than two different notes", async () => {
    expect((await startCluster({ note_ids: ["a", "b"] }, session.viewer_token)).status).toBe(403);
    expect((await startCluster({ note_ids: ["a"] })).status).toBe(400);
    expect((await startCluster({ note_ids: ["a", "a"] })).status).toBe(400);
    expect((await startCluster({ prompt: "x" })).status).toBe(400);
  });
});

describe("AI summary jobs", () => {
  const startSummary = (token: string | null = session.editor_token) =>
    api.createSummaryJob(request(token, "POST", {}), session.board_id);

  it("queues a summary for an editor", async () => {
    const response = await startSummary();
    expect(response.status).toBe(202);
    const job = (await response.json()) as { job_id: string };
    expect(job).toMatchObject({ kind: "summary", status: "queued" });
    expect(await getJob(db, job.job_id)).toMatchObject({ prompt: "Summarize the board", input: null });
  });

  it("refuses viewers, commenters and people who are not signed in", async () => {
    expect((await startSummary(session.viewer_token)).status).toBe(403);
    expect((await startSummary(session.commenter_token)).status).toBe(403);
    expect((await startSummary(null)).status).toBe(401);
  });
});

describe("AI design review jobs", () => {
  const startCritique = (token: string | null = session.commenter_token, body: unknown = {}) =>
    api.createCritiqueJob(request(token, "POST", body), session.board_id);

  it("queues a review for a commenter, with an optional focus", async () => {
    const response = await startCritique(session.commenter_token, { focus: "  security  " });
    expect(response.status).toBe(202);
    const job = (await response.json()) as { job_id: string };
    expect(job).toMatchObject({ kind: "critique", status: "queued" });
    expect(await getJob(db, job.job_id)).toMatchObject({
      prompt: "Critique the design, focusing on: security",
      input: { focus: "security" },
    });
    const plain = (await (await startCritique(session.editor_token, "")).json()) as { job_id: string };
    expect(await getJob(db, plain.job_id)).toMatchObject({ prompt: "Critique the design", input: { focus: "" } });
  });

  it("refuses viewers, strangers, a focus that is too long, and a busy board", async () => {
    expect((await startCritique(session.viewer_token)).status).toBe(403);
    expect((await startCritique(null)).status).toBe(401);
    expect((await startCritique(session.commenter_token, { focus: "x".repeat(501) })).status).toBe(400);
    for (let i = 0; i < MAX_ACTIVE_JOBS; i++) expect((await startCritique()).status).toBe(202);
    expect((await startCritique()).status).toBe(429);
  });

  it("shows the AI's comments as written by Mirro AI", async () => {
    const id = await newId(sticky);
    await startCritique();
    // Other tests leave jobs waiting in the same database: take them until ours comes up.
    let claim = (await claimJob(db, 60_000))!;
    while (claim.boardId !== session.board_id) claim = (await claimJob(db, 60_000))!;
    await finishCritique(db, claim, [{ objectId: id, body: "Risk: x\n\ny" }], {
      objectIds: [id],
      bounds: { x: 0, y: 0, w: 1, h: 1 },
    });
    const { threads } = (await (await comments.listThreads(request(session.viewer_token), session.board_id)).json()) as {
      threads: { object_id: string; comments: { author: string; author_id: string | null; by_ai: boolean; body: string }[] }[];
    };
    expect(threads).toEqual([
      expect.objectContaining({
        object_id: id,
        comments: [expect.objectContaining({ author: "Mirro AI", author_id: null, by_ai: true, body: "Risk: x\n\ny" })],
      }),
    ]);
  });
});

describe("comments", () => {
  type Thread = { id: string; object_id: string; resolved_at: string | null; comments: { author: string; body: string; mentions: string[] }[] };
  type Inbox = { unread: number; notifications: { id: string; kind: string; actor: string; excerpt: string; read: boolean }[] };
  const json = async <T>(response: Response | Promise<Response>) => (await (await response).json()) as T;
  const people = async () =>
    Object.fromEntries(
      (await json<{ people: { id: string; name: string }[] }>(comments.listPeople(request(session.viewer_token), session.board_id))).people.map(
        (p) => [p.name, p.id],
      ),
    );
  const post = (body: unknown, token: string | null = session.commenter_token) =>
    comments.createThread(request(token, "POST", body), session.board_id);
  const threads = async (token = session.viewer_token) =>
    (await json<{ threads: Thread[] }>(comments.listThreads(request(token), session.board_id))).threads;
  const inbox = (token: string) => json<Inbox>(comments.listNotifications(request(token)));

  it("lists the people on the board, without emails", async () => {
    const list = await json<{ people: object[] }>(comments.listPeople(request(session.viewer_token), session.board_id));
    expect(list.people).toHaveLength(4);
    expect(Object.keys(list.people[0]!).sort()).toEqual(["id", "name", "role"]);
  });

  it("a commenter can comment; a viewer cannot", async () => {
    const id = await newId(sticky);
    const response = await post({ object_id: id, body: "Too big?" });
    expect(response.status).toBe(201);
    expect(await threads()).toEqual([
      expect.objectContaining({ object_id: id, comments: [expect.objectContaining({ author: "Commenter", body: "Too big?" })] }),
    ]);
    expect((await post({ object_id: id, body: "me too" }, session.viewer_token)).status).toBe(403);
    expect((await post({ object_id: id, body: "me too" }, null)).status).toBe(401);
    expect((await post({ object_id: id, body: "   " })).status).toBe(400);
    expect((await post({ object_id: "not-on-board", body: "hm" })).status).toBe(404);
    expect(await threads()).toHaveLength(1);
  });

  it("replies and resolving need comment rights too", async () => {
    const { thread_id } = await json<{ thread_id: string }>(post({ object_id: await newId(sticky), body: "Q" }));
    const replyAs = (token: string) =>
      comments.reply(request(token, "POST", { body: "A" }), session.board_id, thread_id);
    const resolveAs = (token: string, resolved = true, id = thread_id) =>
      comments.resolve(request(token, "PATCH", { resolved }), session.board_id, id);
    expect((await replyAs(session.viewer_token)).status).toBe(403);
    expect((await resolveAs(session.viewer_token)).status).toBe(403);
    expect((await replyAs(session.editor_token)).status).toBe(201);
    expect((await resolveAs(session.commenter_token)).status).toBe(200);
    expect((await threads())[0]!.resolved_at).not.toBeNull();
    expect((await resolveAs(session.commenter_token, true, "no-such-thread")).status).toBe(404);
  });

  it("a mention notifies once, never yourself", async () => {
    const ids = await people();
    await post({ object_id: await newId(sticky), body: "@Editor and @Commenter", mentions: [ids.Editor, ids.Editor, ids.Commenter] });
    const editor = await inbox(session.editor_token);
    expect(editor.unread).toBe(1);
    expect(editor.notifications).toEqual([
      expect.objectContaining({ kind: "mention", actor: "Commenter", excerpt: "@Editor and @Commenter", read: false }),
    ]);
    expect((await inbox(session.commenter_token)).unread).toBe(0);
  });

  it("mentioning someone without access does nothing", async () => {
    const other = (await (await api.createEvalSession(request(null, "POST"))).json()) as Session;
    const strangers = await json<{ people: { id: string }[] }>(comments.listPeople(request(other.viewer_token), other.board_id));
    const stranger = strangers.people[0]!.id;
    const response = await post({ object_id: await newId(sticky), body: "@Someone", mentions: [stranger] });
    expect(response.status).toBe(201);
    expect((await threads())[0]!.comments[0]!.mentions).toEqual([]);
    for (const token of [other.owner_token, other.editor_token, other.commenter_token, other.viewer_token]) {
      expect((await inbox(token)).unread).toBe(0);
    }
  });

  it("marks notifications read, only your own", async () => {
    const ids = await people();
    for (const body of ["one", "two"]) await post({ object_id: await newId(sticky), body, mentions: [ids.Editor] });
    const { notifications } = await inbox(session.editor_token);
    const read = (token: string, body: unknown) => json<{ unread: number }>(comments.readNotifications(request(token, "POST", body)));
    expect(await read(session.owner_token, { ids: [notifications[0]!.id] })).toEqual({ unread: 0 });
    expect((await inbox(session.editor_token)).unread).toBe(2);
    expect(await read(session.editor_token, { ids: [notifications[0]!.id] })).toEqual({ unread: 1 });
    expect(await read(session.editor_token, { all: true })).toEqual({ unread: 0 });
    expect((await comments.readNotifications(request(session.editor_token, "POST", {}))).status).toBe(400);
    expect((await comments.listNotifications(request(null))).status).toBe(401);
  });

  it("reaches open boards live: everyone fetches comments, the mentioned person their inbox", async () => {
    const ids = await people();
    const open = (token: string) => {
      const client = new BoardClient({ url: `ws://localhost:${server.port}`, boardId: session.board_id, token });
      client.connect();
      return client;
    };
    const [viewer, editor] = [open(session.viewer_token), open(session.editor_token)];
    try {
      await vi.waitFor(() => expect([viewer.state.connection, editor.state.connection]).toEqual(["online", "online"]));
      const before = { viewer: { ...viewer.state }, editor: { ...editor.state } };
      await post({ object_id: await newId(sticky), body: "@Editor look", mentions: [ids.Editor] });
      await vi.waitFor(() => expect(viewer.state.commentsVersion).toBeGreaterThan(before.viewer.commentsVersion));
      await vi.waitFor(() => expect(editor.state.notificationsVersion).toBeGreaterThan(before.editor.notificationsVersion));
      expect(viewer.state.notificationsVersion).toBe(before.viewer.notificationsVersion);
    } finally {
      viewer.destroy();
      editor.destroy();
    }
  });

  it("still saves the comment when the sync server cannot be told", async () => {
    const id = await newId(sticky);
    const offline = createCommentsApi({ db, authSecret, internalSecret, syncHttpUrl: "http://localhost:1", evalHooks: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Creating a thread checks the object first, so that needs the sync server; a reply does not.
    expect((await offline.createThread(request(session.commenter_token, "POST", { object_id: id, body: "x" }), session.board_id)).status).toBe(503);
    const { thread_id } = await json<{ thread_id: string }>(post({ object_id: id, body: "first" }));
    const reply = await offline.reply(request(session.editor_token, "POST", { body: "second" }), session.board_id, thread_id);
    expect(reply.status).toBe(201);
    expect((await threads())[0]!.comments).toHaveLength(2);
    vi.restoreAllMocks();
  });
});

describe("versions", () => {
  type Version = { id: string; kind: string; name: string | null; object_count: number };
  const json = async <T>(response: Response | Promise<Response>) => (await (await response).json()) as T;
  const save = (name: string, token: string = session.editor_token) =>
    versions.save(request(token, "POST", { name }), session.board_id);
  const restore = (id: string, token: string = session.editor_token) =>
    versions.restore(request(token, "POST", {}), session.board_id, id);
  const listAll = async (token = session.viewer_token) =>
    (await json<{ versions: Version[] }>(versions.list(request(token), session.board_id))).versions;
  const texts = async () => (await list()).map((o) => o.text).sort();

  it("lets anyone on the board see versions, and editors save named ones", async () => {
    await newId({ ...sticky, text: "one" });
    const response = await save("First draft");
    expect(response.status).toBe(201);
    const { id } = await json<{ id: string }>(response);
    expect((await listAll()).find((v) => v.id === id)).toMatchObject({ kind: "named", name: "First draft", object_count: 1 });
    const opened = await json<{ objects: { text: string }[] }>(versions.get(request(session.viewer_token), session.board_id, id));
    expect(opened.objects.map((o) => o.text)).toEqual(["one"]);
    expect((await save("nope", session.commenter_token)).status).toBe(403);
    expect((await save("nope", session.viewer_token)).status).toBe(403);
    expect((await save("   ")).status).toBe(400);
    expect((await versions.get(request(session.viewer_token), session.board_id, "missing")).status).toBe(404);
  });

  it("only editors and owners can restore", async () => {
    await newId({ ...sticky, text: "v1" });
    const { id } = await json<{ id: string }>(save("v1"));
    await newId({ ...sticky, text: "later" });
    for (const token of [session.viewer_token, session.commenter_token]) {
      expect((await restore(id, token)).status).toBe(403);
    }
    expect(await texts()).toEqual(["later", "v1"]);
    expect((await restore(id, session.editor_token)).status).toBe(200);
    expect(await texts()).toEqual(["v1"]);
    await newId({ ...sticky, text: "again" });
    expect((await restore(id, session.owner_token)).status).toBe(200);
    expect(await texts()).toEqual(["v1"]);
  });

  it("restore brings back deleted objects, removes newer ones, and can be reversed", async () => {
    const a = await newId({ ...sticky, text: "a" });
    await newId({ ...sticky, text: "b" });
    const { id } = await json<{ id: string }>(save("a and b"));
    await patch(a, { text: "a, edited" });
    await newId({ ...sticky, text: "c" });
    const before = await texts();

    const result = await json<{ created: number; updated: number; deleted: number; backup_id: string }>(restore(id));
    expect(result).toMatchObject({ created: 0, updated: 1, deleted: 1 });
    expect(await texts()).toEqual(["a", "b"]);
    expect((await listAll())[0]).toMatchObject({ id: result.backup_id, kind: "backup", name: "Before restoring “a and b”" });

    expect((await restore(result.backup_id)).status).toBe(200);
    expect(await texts()).toEqual(before);
  });

  it("refuses a version that belongs to another board", async () => {
    const other = (await (await api.createEvalSession(request(null, "POST"))).json()) as Session;
    const theirs = await json<{ id: string }>(versions.save(request(other.editor_token, "POST", { name: "x" }), other.board_id));
    expect((await restore(theirs.id)).status).toBe(404);
    expect((await versions.get(request(session.viewer_token), session.board_id, theirs.id)).status).toBe(404);
  });
});
