import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { bearerToken } from "@mirro/auth";
import { type Db, getVersion, saveVersion } from "@mirro/db";
import {
  InvalidObjectError,
  applyAiRun,
  aiRunInputSchema,
  createObject,
  createObjectSchema,
  getObject,
  listObjects,
  restoreObjects,
  updateObject,
  updateObjectSchema,
  versionInputSchema,
} from "@mirro/shared";
import { sql } from "drizzle-orm";
import * as Y from "yjs";
import { ZodError, z } from "zod";
import type { Connections } from "./connections";
import type { Rooms } from "./rooms";

const MAX_BODY_BYTES = 1024 * 1024;
const commentsChangedSchema = z.object({ notify: z.array(z.string().min(1)).max(1000).default([]) });
const byUser = z.object({ by: z.string().min(1) });

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Deps {
  db: Db;
  rooms: Rooms;
  connections: Connections;
  internalSecret: string;
}

interface Result {
  status: number;
  body: unknown;
}

/**
 * Internal API for the web app and the AI worker. They check the user's role
 * first; the shared secret proves that the caller is one of our services.
 */
export function createHttpHandler(deps: Deps) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { status, body } = await route(req, deps).catch(toErrorResult);
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  };
}

async function route(req: IncomingMessage, { db, rooms, connections, internalSecret }: Deps): Promise<Result> {
  const path = new URL(req.url ?? "/", "http://sync").pathname;
  if (req.method === "GET" && path === "/health") return health(db);

  if (!sameSecret(bearerToken(req.headers.authorization), internalSecret)) {
    throw new HttpError(401, "Unauthorized");
  }
  const user = /^\/internal\/users\/([\w-]+)\/access-changed$/.exec(path);
  if (user && req.method === "POST") {
    return { status: 200, body: { checked: await connections.recheckUser(user[1]!) } };
  }
  const changed = /^\/internal\/boards\/([\w-]+)\/comments-changed$/.exec(path);
  if (changed && req.method === "POST") {
    const { notify } = commentsChangedSchema.parse(await readJson(req));
    const board = connections.signalBoard(changed[1]!, "comments");
    const people = notify.reduce((sum, userId) => sum + connections.signalUser(userId, "notifications"), 0);
    return { status: 200, body: { board, people } };
  }
  const named = /^\/internal\/boards\/([\w-]+)\/versions$/.exec(path);
  if (named && req.method === "POST") {
    const { name, by } = versionInputSchema.extend(byUser.shape).parse(await readJson(req));
    return rooms.use(named[1]!, async (room) => {
      const id = await saveVersion(db, { boardId: room.boardId, kind: "named", name, objects: listObjects(room.doc), createdBy: by });
      return { status: 201, body: { id } };
    });
  }
  const restore = /^\/internal\/boards\/([\w-]+)\/versions\/([\w-]+)\/restore$/.exec(path);
  if (restore && req.method === "POST") {
    const { by } = byUser.parse(await readJson(req));
    return restoreVersion(db, rooms, restore[1]!, restore[2]!, by);
  }
  // The whole board, so the web app can put it in the page and the browser draws before its WebSocket is open.
  const state = /^\/internal\/boards\/([\w-]+)\/state$/.exec(path);
  if (state && req.method === "GET") {
    return rooms.use(state[1]!, async ({ doc }) => ({
      status: 200,
      body: { state: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64") },
    }));
  }
  const run = /^\/internal\/boards\/([\w-]+)\/ai-runs$/.exec(path);
  if (run && req.method === "POST") {
    const input = aiRunInputSchema.parse(await readJson(req));
    return rooms.use(run[1]!, async (room) => {
      const result = applyAiRun(room.doc, input);
      await room.save();
      return { status: result.alreadyApplied ? 200 : 201, body: result };
    });
  }
  const match = /^\/internal\/boards\/([\w-]+)\/objects(?:\/([^/]+))?$/.exec(path);
  if (!match) throw new HttpError(404, "Not found");
  const boardId = match[1]!;
  const objectId = match[2];

  if (req.method === "GET" && !objectId) {
    return rooms.use(boardId, async ({ doc }) => ({
      status: 200,
      body: { objects: listObjects(doc) },
    }));
  }
  if (req.method === "GET" && objectId) {
    return rooms.use(boardId, async ({ doc }) => {
      const object = getObject(doc, objectId);
      if (!object) throw new HttpError(404, "Object not found");
      return { status: 200, body: object };
    });
  }
  if (req.method === "POST" && !objectId) {
    const input = createObjectSchema.parse(await readJson(req));
    return rooms.use(boardId, async (room) => {
      const id = createObject(room.doc, input);
      await room.save();
      return { status: 201, body: { id } };
    });
  }
  if (req.method === "PATCH" && objectId) {
    const patch = updateObjectSchema.parse(await readJson(req));
    return rooms.use(boardId, async (room) => {
      if (!updateObject(room.doc, objectId, patch)) throw new HttpError(404, "Object not found");
      const updated = getObject(room.doc, objectId);
      await room.save();
      return { status: 200, body: updated };
    });
  }
  throw new HttpError(405, "Method not allowed");
}

/**
 * Makes the live board equal to the version, as one edit everyone online receives.
 * The board as it was is saved first as a backup version, so the restore can be
 * reversed by restoring that. If the backup cannot be saved, the board is put back.
 */
async function restoreVersion(db: Db, rooms: Rooms, boardId: string, versionId: string, by: string): Promise<Result> {
  const version = await getVersion(db, boardId, versionId);
  if (!version) throw new HttpError(404, "Version not found");
  return rooms.use(boardId, async (room) => {
    // No await between reading the board and changing it, so no edit can slip in between.
    const before = listObjects(room.doc);
    const result = restoreObjects(room.doc, version.objects);
    let backupId: string;
    try {
      backupId = await saveVersion(db, { boardId, kind: "backup", name: backupName(version), objects: before, createdBy: by });
    } catch (error) {
      restoreObjects(room.doc, before);
      throw error;
    }
    await room.save();
    return { status: 200, body: { ...result, backup_id: backupId } };
  });
}

function backupName(version: { name: string | null; createdAt: Date }): string {
  const when = `${version.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return version.name ? `Before restoring “${version.name}”` : `Before restoring the version from ${when}`;
}

async function health(db: Db): Promise<Result> {
  try {
    await db.execute(sql`select 1`);
    return { status: 200, body: { ok: true } };
  } catch {
    return { status: 503, body: { ok: false, error: "Database unreachable" } };
  }
}

function sameSecret(given: string | null, expected: string): boolean {
  const a = Buffer.from(given ?? "");
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: AsyncIterable<Buffer>): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Body too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Body is not valid JSON");
  }
}

function toErrorResult(error: unknown): Result {
  if (error instanceof HttpError) return { status: error.status, body: { error: error.message } };
  if (error instanceof InvalidObjectError) return { status: 400, body: { error: error.message } };
  if (error instanceof ZodError) {
    const problems = error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean).join(": "));
    return { status: 400, body: { error: problems.join("; ") } };
  }
  console.error("Internal request failed:", error);
  return { status: 500, body: { error: "Internal error" } };
}
