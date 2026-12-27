import "fake-indexeddb/auto";
import { signToken } from "@mirro/auth";
import { type Db, createEvalBoard, getVersion, listVersions, saveVersion, schema } from "@mirro/db";
import { createTestDb } from "@mirro/db/testing";
import { type Role, createObject, deleteObject, getObject, listObjects, updateObject } from "@mirro/shared";
import { BoardClient, type LocalStore, Message, encodeMessage, indexedDbStore } from "@mirro/sync-client";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket as NodeWebSocket } from "ws";
import * as Y from "yjs";
import { type SyncServerOptions, startSyncServer } from "../src/server";

const authSecret = "a".repeat(32);
const internalSecret = "i".repeat(32);

let db: Db;
let closeDb: () => Promise<void>;
let server: Awaited<ReturnType<typeof startSyncServer>>;
let boardId: string;
let userIds: Record<Role, string>;
let clients: BoardClient[] = [];

const start = (options: Partial<SyncServerOptions> = {}) =>
  startSyncServer({ db, authSecret, internalSecret, port: 0, ...options });
const until = (check: () => unknown) =>
  vi.waitFor(async () => expect(await check()).toBeTruthy(), { timeout: 4000, interval: 10 });

beforeAll(async () => {
  ({ db, close: closeDb } = await createTestDb());
});
afterAll(() => closeDb());
beforeEach(async () => {
  ({ boardId, userIds } = await createEvalBoard(db));
  server = await start();
});
afterEach(async () => {
  for (const client of clients) client.destroy();
  clients = [];
  await server.close();
  vi.restoreAllMocks();
});

function openWith(token: string, board = boardId, store?: LocalStore): BoardClient {
  const client = new BoardClient({ url: `ws://localhost:${server.port}`, boardId: board, token, store });
  clients.push(client);
  client.connect();
  return client;
}
async function online(role: Role = "editor", store?: LocalStore): Promise<BoardClient> {
  const client = openWith(await signToken(userIds[role], authSecret), boardId, store);
  await until(() => client.state.connection === "online");
  return client;
}
const count = (client: BoardClient) => listObjects(client.doc).length;
const savedRows = () => db.$count(schema.boardUpdates, eq(schema.boardUpdates.boardId, boardId));
const contents = (client: BoardClient) =>
  JSON.stringify(listObjects(client.doc).sort((a, b) => a.id.localeCompare(b.id)));
const socketOf = (client: BoardClient) => (client as unknown as { socket: WebSocket }).socket;
const internal = (init: RequestInit = {}, secret = internalSecret) =>
  fetch(`http://localhost:${server.port}/internal/boards/${boardId}/objects`, {
    ...init,
    headers: { authorization: `Bearer ${secret}` },
  });

describe("live editing", () => {
  it("shows one person's edit to another and reports it as saved", async () => {
    const [a, b] = [await online("owner"), await online("editor")];
    const id = createObject(a.doc, { type: "sticky", text: "hi" });
    expect(a.state.saved).toBe(false);
    await until(() => getObject(b.doc, id)?.text === "hi");
    await until(() => a.state.saved);
    expect(await savedRows()).toBe(1);
  });

  it("loses nothing when 10 people create 20 objects each at once", async () => {
    const people = await Promise.all(Array.from({ length: 10 }, () => online()));
    await Promise.all(
      people.map(async (person) => {
        for (let i = 0; i < 20; i++) {
          createObject(person.doc, { type: "rect", x: i });
          if (i % 5 === 0) await new Promise((r) => setTimeout(r, 1));
        }
      }),
    );
    await until(() => people.every((p) => count(p) === 200));
    expect(new Set(people.map(contents)).size).toBe(1);
  });

  it("keeps a cursor when a reconnected browser's old connection closes later", async () => {
    const b = await online("owner");
    const url = `ws://localhost:${server.port}`;
    const token = await signToken(userIds.editor, authSecret);
    const doc = new Y.Doc();
    const tab = (): BoardClient => {
      const client = new BoardClient({ url, boardId, token, doc });
      clients.push(client);
      client.connect();
      return client;
    };
    const before = tab();
    await until(() => before.state.connection === "online");
    before.awareness.setLocalState({ name: "Ana", n: 1 });
    await until(() => b.awareness.getStates().get(doc.clientID)?.n === 1);

    // Same browser, same Yjs client id, new connection, while the server still has the old one.
    const after = tab();
    await until(() => after.state.connection === "online");
    after.awareness.setLocalState({ name: "Ana", n: 2 });
    after.awareness.setLocalState({ name: "Ana", n: 3 });
    await until(() => b.awareness.getStates().get(doc.clientID)?.n === 3);
    before.destroy();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(b.awareness.getStates().get(doc.clientID)?.n).toBe(3);
    after.destroy();
    await until(() => !b.awareness.getStates().has(doc.clientID));
  });

  it("removes my old cursor when I come back without one, even if my old connection seems alive", async () => {
    const b = await online("owner");
    const url = `ws://localhost:${server.port}`;
    const token = await signToken(userIds.editor, authSecret);
    const doc = new Y.Doc();
    // The old connection stays open: like one that died without the server noticing yet.
    const dead = new BoardClient({ url, boardId, token, doc });
    clients.push(dead);
    dead.connect();
    await until(() => dead.state.connection === "online");
    dead.awareness.setLocalState({ name: "Ana", cursor: { x: 1, y: 1 } });
    await until(() => b.awareness.getStates().get(doc.clientID)?.cursor);

    // The mouse left the board while offline: the new connection starts with no cursor.
    const back = new BoardClient({ url, boardId, token, doc });
    clients.push(back);
    back.awareness.setLocalState(null);
    back.connect();
    await until(() => !b.awareness.getStates().has(doc.clientID));
  });

  it("shares cursors and removes them when a person leaves", async () => {
    const [a, b] = [await online(), await online("viewer")];
    a.awareness.setLocalState({ name: "Ana" });
    await until(() => b.awareness.getStates().get(a.doc.clientID)?.name === "Ana");
    a.disconnect();
    await until(() => !b.awareness.getStates().has(a.doc.clientID));
  });
});

describe("permissions", () => {
  it.each(["viewer", "commenter"] as const)("ignores raw updates from a %s", async (role) => {
    const [reader, editor] = [await online(role), await online("editor")];
    const hacked = new Y.Doc();
    createObject(hacked, { type: "sticky", text: "hacked" });
    // Sent straight to the socket, because the client would refuse to send it.
    const socket = socketOf(reader);
    socket.send(encodeMessage(Message.Update, Y.encodeStateAsUpdate(hacked)));
    // Messages are handled in order, so an answer to this one proves that the
    // server has already dealt with the update above.
    const answered = new Promise((r) => socket.addEventListener("message", r, { once: true }));
    socket.send(encodeMessage(Message.StateVector, Y.encodeStateVector(new Y.Doc())));
    await answered;
    const id = createObject(editor.doc, { type: "sticky", text: "real" });
    await until(() => getObject(reader.doc, id));
    await until(() => editor.state.saved);
    const { objects } = (await (await internal()).json()) as { objects: { text: string }[] };
    expect(objects.map((o) => o.text)).toEqual(["real"]);
  });

  it("refuses bad tokens, strangers and unknown boards without retrying", async () => {
    const other = await createEvalBoard(db);
    const token = await signToken(userIds.owner, authSecret);
    const refused = [
      openWith(token, other.boardId),
      openWith(token, "no-such-board"),
      openWith("forged"),
    ];
    await until(() => refused.every((c) => c.state.connection === "denied"));
    expect(server.rooms.size).toBe(0);
    expect(refused.map((c) => c.state.deniedReason)).toEqual([
      "You are not a member of this board",
      "Board not found",
      "Invalid or expired token",
    ]);
  });
});

describe("offline and restart", () => {
  it("merges edits made while disconnected, from both sides", async () => {
    const [a, b] = [await online(), await online()];
    const id = createObject(a.doc, { type: "sticky", text: "Plan" });
    await until(() => getObject(b.doc, id));
    a.disconnect();
    updateObject(a.doc, id, { text: "Plan A" });
    createObject(a.doc, { type: "rect" });
    updateObject(b.doc, id, { x: 777 });
    createObject(b.doc, { type: "ellipse" });
    a.connect();
    await until(() => count(a) === 3 && contents(a) === contents(b));
    expect(getObject(b.doc, id)).toMatchObject({ text: "Plan A", x: 777 });
    await until(() => a.state.saved);
  });

  it("keeps the board across a restart, and clients reconnect on their own", async () => {
    const a = await online();
    createObject(a.doc, { type: "sticky", text: "before" });
    await until(() => a.state.saved);
    const { port } = server;
    await server.close();
    await until(() => a.state.connection === "offline");
    createObject(a.doc, { type: "sticky", text: "during" });
    server = await start({ port });
    await until(() => a.state.connection === "online" && a.state.saved);
    const fresh = await online("viewer");
    await until(() => count(fresh) === 2);
  });

  it("saves edits that were still waiting when the server shut down", async () => {
    await server.rooms.use(boardId, async (room) => createObject(room.doc, { type: "sticky" }));
    expect(await savedRows()).toBe(0);
    await server.close();
    expect(await savedRows()).toBe(1);
  });
});

describe("a copy on this device", () => {
  /** Each person has their own browser, so their own store. */
  const deviceOf = (role: Role) => indexedDbStore(`${boardId}:${role}`);
  const notify = (userId: string) =>
    fetch(`http://localhost:${server.port}/internal/users/${userId}/access-changed`, {
      method: "POST",
      headers: { authorization: `Bearer ${internalSecret}` },
    });
  const closeTab = async (client: BoardClient) => {
    await client.flushed();
    client.destroy();
  };

  it("keeps edits made offline after the tab is closed, and sends them when it opens again", async () => {
    const owner = await online("owner");
    const ben = await online("editor", deviceOf("editor"));
    createObject(owner.doc, { type: "sticky", text: "from Ana" });
    await until(() => count(ben) === 1);
    ben.disconnect();
    const id = createObject(ben.doc, { type: "sticky", text: "written offline" });
    expect(ben.state).toMatchObject({ connection: "offline", saved: false, onDevice: true });
    await closeTab(ben);
    expect(getObject(owner.doc, id)).toBeUndefined();

    const reopened = openWith(await signToken(userIds.editor, authSecret), boardId, deviceOf("editor"));
    await reopened.ready;
    // Before connecting: both the synced object and the offline one are there.
    expect(count(reopened)).toBe(2);
    expect(reopened.state.saved).toBe(false);
    await until(() => getObject(owner.doc, id)?.text === "written offline");
    await until(() => reopened.state.saved);
    expect((await deviceOf("editor").load()).saved).toBe(true);
  });

  it("merges two people who both edited offline and closed their tabs", async () => {
    const owner = await online("owner", deviceOf("owner"));
    const ben = await online("editor", deviceOf("editor"));
    const id = createObject(owner.doc, { type: "sticky", text: "Plan" });
    await until(() => getObject(ben.doc, id));
    owner.disconnect();
    ben.disconnect();
    updateObject(owner.doc, id, { text: "Plan A" });
    createObject(owner.doc, { type: "rect" });
    updateObject(ben.doc, id, { x: 500 });
    createObject(ben.doc, { type: "ellipse" });
    await Promise.all([closeTab(owner), closeTab(ben)]);

    const [a, b] = [await online("owner", deviceOf("owner")), await online("editor", deviceOf("editor"))];
    await until(() => count(a) === 3 && contents(a) === contents(b));
    expect(getObject(a.doc, id)).toMatchObject({ text: "Plan A", x: 500 });
    await until(() => a.state.saved && b.state.saved);
  });

  it("refuses edits made offline by someone who lost edit rights meanwhile, and clears their copy", async () => {
    const owner = await online("owner");
    const ben = await online("editor", deviceOf("editor"));
    ben.disconnect();
    createObject(ben.doc, { type: "sticky", text: "too late" });
    await ben.flushed();
    await db.update(schema.workspaceMembers).set({ role: "viewer" }).where(eq(schema.workspaceMembers.userId, userIds.editor));
    ben.connect();
    await until(() => ben.state.refused);
    expect(ben.state.me?.role).toBe("viewer");
    expect(await deviceOf("editor").load()).toEqual({ updates: [], saved: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(count(owner)).toBe(0);

    const reopened = await online("viewer");
    await until(() => reopened.state.saved);
    expect(count(reopened)).toBe(0);
  });

  it("tells the person when the server refuses an edit", async () => {
    const ben = await online("editor", deviceOf("editor"));
    await db.update(schema.workspaceMembers).set({ role: "viewer" }).where(eq(schema.workspaceMembers.userId, userIds.editor));
    await notify(userIds.editor);
    await until(() => ben.state.me?.role === "viewer");
    const forged = new Y.Doc();
    createObject(forged, { type: "rect" });
    socketOf(ben).send(encodeMessage(Message.Update, Y.encodeStateAsUpdate(forged)));
    await until(() => ben.state.refused);
  });

  it("removes the copy when access to the board is gone", async () => {
    const ben = await online("editor", deviceOf("editor"));
    createObject(ben.doc, { type: "sticky" });
    await until(() => ben.state.saved);
    await ben.flushed();
    expect((await deviceOf("editor").load()).updates.length).toBeGreaterThan(0);
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, userIds.editor));
    await notify(userIds.editor);
    await until(() => ben.state.connection === "denied");
    await ben.flushed();
    expect((await deviceOf("editor").load()).updates).toEqual([]);
    expect(ben.state.deniedReason).toBe("Your access to this board was removed");
  });
});

describe("rooms", () => {
  it("loads one document when people join together", async () => {
    const rooms = await Promise.all(Array.from({ length: 5 }, () => server.rooms.acquire(boardId)));
    expect(new Set(rooms).size).toBe(1);
    for (const _ of rooms) server.rooms.release(boardId);
  });

  it("unloads an empty board, compacts it, and can load it again", async () => {
    await server.close();
    server = await start({ unloadAfterMs: 20 });
    const a = await online();
    createObject(a.doc, { type: "sticky" });
    await until(() => a.state.saved);
    a.disconnect();
    await until(() => server.rooms.size === 0);
    expect(await savedRows()).toBe(0);
    const b = await online();
    await until(() => count(b) === 1);
  });

  it("loses nothing when people come and go while the board unloads", async () => {
    await server.close();
    server = await start({ unloadAfterMs: 0, compactAfter: 3 });
    for (let i = 0; i < 60; i++) {
      await server.rooms.use(boardId, async (room) => createObject(room.doc, { type: "rect", x: i }));
      await new Promise((r) => setTimeout(r, i % 6));
    }
    const a = await online();
    await until(() => count(a) === 60);
  });

  it("keeps edits and recovers when the database fails", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const a = await online();
    await db.execute(sql`ALTER TABLE board_updates RENAME TO board_updates_gone`);
    try {
      createObject(a.doc, { type: "sticky" });
      await until(() => errors.mock.calls.length > 0);
      expect(a.state.saved).toBe(false);
    } finally {
      await db.execute(sql`ALTER TABLE board_updates_gone RENAME TO board_updates`);
    }
    await until(() => a.state.saved);
    expect(await savedRows()).toBe(1);
  });
});

describe("robustness", () => {
  it("closes only the connection that sends garbage", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const [bad, good] = [await online(), await online()];
    const socket = socketOf(bad);
    const closed = new Promise<number>((r) => socket.addEventListener("close", (e) => r(e.code)));
    socket.send(new Uint8Array([Message.Update, 5, 255, 255, 255, 255, 255]));
    expect(await closed).toBe(1003);
    expect(good.state.connection).toBe("online");
  });

  it("gives the whole board to our services, and only to them", async () => {
    const ana = await online("editor");
    createObject(ana.doc, { type: "sticky", text: "in the page" });
    await until(() => ana.state.saved);
    const url = `http://localhost:${server.port}/internal/boards/${boardId}/state`;
    expect((await fetch(url, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const response = await fetch(url, { headers: { authorization: `Bearer ${internalSecret}` } });
    const { state } = (await response.json()) as { state: string };
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Buffer.from(state, "base64"));
    expect(listObjects(copy).map((o) => o.text)).toEqual(["in the page"]);
  });

  it("a board seeded from the page is drawn at once, never sent back, and a viewer is not refused", async () => {
    const ana = await online("editor");
    for (let i = 0; i < 3; i++) createObject(ana.doc, { type: "sticky", text: `note ${i}` });
    await until(() => ana.state.saved);
    const rowsBefore = await savedRows();

    const viewer = new BoardClient({
      url: `ws://localhost:${server.port}`,
      boardId,
      token: await signToken(userIds.viewer, authSecret),
    });
    clients.push(viewer);
    viewer.seed(Y.encodeStateAsUpdate(ana.doc));
    expect(count(viewer)).toBe(3);
    expect(viewer.state.saved).toBe(true);
    viewer.connect();
    await until(() => viewer.state.connection === "online");
    createObject(ana.doc, { type: "sticky", text: "after the page" });
    await until(() => count(viewer) === 4 && ana.state.saved);
    expect(viewer.state.refused).toBe(false);
    expect(viewer.state.saved).toBe(true);
    expect(await savedRows()).toBe(rowsBefore + 1);
  });

  it("requires the internal secret", async () => {
    expect((await internal({}, "wrong")).status).toBe(401);
    expect((await internal()).status).toBe(200);
  });

  it("compresses large messages when the browser offers it", async () => {
    const socket = new NodeWebSocket(`ws://localhost:${server.port}/boards/${boardId}`);
    await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject));
    expect(socket.extensions).toContain("permessage-deflate");
    socket.close();
  });

  it("reports database health", async () => {
    expect((await fetch(`http://localhost:${server.port}/health`)).status).toBe(200);
  });
});

describe("role changes on open connections", () => {
  const accessChanged = async (userId: string) =>
    (
      await fetch(`http://localhost:${server.port}/internal/users/${userId}/access-changed`, {
        method: "POST",
        headers: { authorization: `Bearer ${internalSecret}` },
      })
    ).json();
  const setRole = (role: Role, userId = userIds.editor) =>
    db.update(schema.workspaceMembers).set({ role }).where(eq(schema.workspaceMembers.userId, userId));

  it("takes edit rights away from a demoted editor at once, without a reconnect", async () => {
    const [owner, ben] = [await online("owner"), await online("editor")];
    await setRole("viewer");
    expect(await accessChanged(userIds.editor)).toEqual({ checked: 1 });
    await until(() => ben.state.me?.role === "viewer");
    expect(ben.state.connection).toBe("online");

    // Even a hand-made update on Ben's socket is now ignored by the server.
    const forged = new Y.Doc();
    createObject(forged, { type: "rect" });
    socketOf(ben).send(encodeMessage(Message.Update, Y.encodeStateAsUpdate(forged)));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(count(owner)).toBe(0);
  });

  it("lets a promoted viewer edit without reconnecting", async () => {
    const [owner, vic] = [await online("owner"), await online("viewer")];
    await setRole("editor", userIds.viewer);
    await accessChanged(userIds.viewer);
    await until(() => vic.state.me?.role === "editor");
    createObject(vic.doc, { type: "sticky", text: "now I can" });
    await until(() => count(owner) === 1);
  });

  it("disconnects someone who was removed from the board", async () => {
    const ben = await online("editor");
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, userIds.editor));
    await accessChanged(userIds.editor);
    await until(() => ben.state.connection === "denied");
  });

  it("notices a change even if the notice never arrives", async () => {
    await server.close();
    server = await start({ accessCheckMs: 50 });
    const ben = await online("editor");
    await setRole("commenter");
    await until(() => ben.state.me?.role === "commenter");
  });
});

describe("comment signals", () => {
  const changed = (board: string, notify?: string[]) =>
    fetch(`http://localhost:${server.port}/internal/boards/${board}/comments-changed`, {
      method: "POST",
      headers: { authorization: `Bearer ${internalSecret}` },
      body: JSON.stringify(notify ? { notify } : {}),
    });

  it("tells everyone on the board to fetch comments, and mentioned people their notifications", async () => {
    const [owner, viewer] = [await online("owner"), await online("viewer")];
    // The editor has another board open: the notification still reaches them there.
    const other = await createEvalBoard(db);
    await db.insert(schema.workspaceMembers).values({
      workspaceId: (await db.select().from(schema.boards).where(eq(schema.boards.id, other.boardId)))[0]!.workspaceId,
      userId: userIds.editor,
      role: "editor",
    });
    const elsewhere = openWith(await signToken(userIds.editor, authSecret), other.boardId);
    await until(() => elsewhere.state.connection === "online");
    const before = [owner, viewer, elsewhere].map((c) => ({ ...c.state }));

    const response = await changed(boardId, [userIds.editor]);
    expect(await response.json()).toEqual({ board: 2, people: 1 });
    await until(() => owner.state.commentsVersion > before[0]!.commentsVersion);
    await until(() => viewer.state.commentsVersion > before[1]!.commentsVersion);
    await until(() => elsewhere.state.notificationsVersion > before[2]!.notificationsVersion);
    expect(elsewhere.state.commentsVersion).toBe(before[2]!.commentsVersion);
    expect(owner.state.notificationsVersion).toBe(before[0]!.notificationsVersion);
  });

  it("needs the internal secret", async () => {
    const response = await fetch(`http://localhost:${server.port}/internal/boards/${boardId}/comments-changed`, {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("answers whether an object is on the board", async () => {
    const id = await server.rooms.use(boardId, async ({ doc }) => createObject(doc, { type: "sticky" }));
    const get = (objectId: string) =>
      fetch(`http://localhost:${server.port}/internal/boards/${boardId}/objects/${objectId}`, {
        headers: { authorization: `Bearer ${internalSecret}` },
      });
    expect(await (await get(id)).json()).toMatchObject({ id, type: "sticky" });
    expect((await get("missing")).status).toBe(404);
  });
});

describe("versions", () => {
  const post = (path: string, body: object) =>
    fetch(`http://localhost:${server.port}/internal/boards/${boardId}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${internalSecret}` },
      body: JSON.stringify(body),
    });
  const texts = (client: BoardClient) =>
    listObjects(client.doc)
      .map((o) => o.text)
      .sort();

  it("keeps an automatic version of the board as it was before the first edit after a quiet spell", async () => {
    await server.close();
    server = await start({ autoVersionMs: 300 });
    const ana = await online("editor");
    createObject(ana.doc, { type: "sticky", text: "careful work" });
    await until(() => ana.state.saved);
    // The board had no version: the first edit made one of the board before it (empty, so none is kept).
    expect(await listVersions(db, boardId)).toEqual([]);

    createObject(ana.doc, { type: "sticky", text: "more" });
    await until(async () => (await listVersions(db, boardId)).length === 1);
    const [auto] = await listVersions(db, boardId);
    expect(auto).toMatchObject({ kind: "auto", objectCount: 1 });

    // A burst of edits right after makes no more versions; the next quiet spell does.
    for (let i = 0; i < 5; i++) createObject(ana.doc, { type: "rect" });
    await until(() => ana.state.saved);
    expect(await listVersions(db, boardId)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 350));
    for (const o of listObjects(ana.doc)) deleteObject(ana.doc, o.id);
    await until(async () => (await listVersions(db, boardId)).length === 2);
    const latest = await getVersion(db, boardId, (await listVersions(db, boardId))[0]!.id);
    // The version has the 7 objects from before the delete, not the empty board.
    expect(latest!.objects).toHaveLength(7);
  });

  it("saves a named version of the live board", async () => {
    const ana = await online("editor");
    createObject(ana.doc, { type: "sticky", text: "a" });
    await until(() => ana.state.saved);
    const response = await post("/versions", { name: " Sprint 1 ", by: userIds.editor });
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect(await getVersion(db, boardId, id)).toMatchObject({ kind: "named", name: "Sprint 1", objectCount: 1, createdBy: "Editor" });
    expect((await post("/versions", { name: "", by: userIds.editor })).status).toBe(400);
  });

  it("restores for everyone online, who all converge, and the restore can be reversed", async () => {
    const [ana, ben] = [await online("owner"), await online("editor")];
    const keep = createObject(ana.doc, { type: "sticky", text: "keep" });
    const lost = createObject(ana.doc, { type: "sticky", text: "will be deleted" });
    await until(() => ana.state.saved && listObjects(ben.doc).length === 2);
    const versionId = await saveVersion(db, { boardId, kind: "named", name: "good", objects: listObjects(ana.doc) });

    deleteObject(ben.doc, lost);
    updateObject(ben.doc, keep, { text: "keep, but changed" });
    createObject(ana.doc, { type: "rect", text: "newer" });
    await until(() => texts(ana).join() === texts(ben).join() && texts(ana).length === 2);
    const before = texts(ana);

    const response = await post(`/versions/${versionId}/restore`, { by: userIds.owner });
    expect(response.status).toBe(200);
    const result = (await response.json()) as { created: number; updated: number; deleted: number; backup_id: string };
    expect(result).toMatchObject({ created: 1, updated: 1, deleted: 1 });
    for (const client of [ana, ben]) await until(() => texts(client).join() === "keep,will be deleted");
    expect(getObject(ben.doc, lost)?.text).toBe("will be deleted");

    const backup = await getVersion(db, boardId, result.backup_id);
    expect(backup).toMatchObject({ kind: "backup", name: "Before restoring “good”", createdBy: "Owner" });
    await post(`/versions/${result.backup_id}/restore`, { by: userIds.owner });
    for (const client of [ana, ben]) await until(() => texts(client).join() === before.join());
  });

  it("refuses a version of another board", async () => {
    const other = await createEvalBoard(db);
    const id = await saveVersion(db, { boardId: other.boardId, kind: "named", name: "theirs", objects: [] });
    expect((await post(`/versions/${id}/restore`, { by: userIds.owner })).status).toBe(404);
  });
});
