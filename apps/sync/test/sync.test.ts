import { signToken } from "@mirro/auth";
import { type Db, createEvalBoard, schema } from "@mirro/db";
import { createTestDb } from "@mirro/db/testing";
import { type Role, createObject, getObject, listObjects, updateObject } from "@mirro/shared";
import { BoardClient, Message, encodeMessage } from "@mirro/sync-client";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

function openWith(token: string, board = boardId): BoardClient {
  const client = new BoardClient({ url: `ws://localhost:${server.port}`, boardId: board, token });
  clients.push(client);
  client.connect();
  return client;
}
async function online(role: Role = "editor"): Promise<BoardClient> {
  const client = openWith(await signToken(userIds[role], authSecret));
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

  it("requires the internal secret", async () => {
    expect((await internal({}, "wrong")).status).toBe(401);
    expect((await internal()).status).toBe(200);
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
