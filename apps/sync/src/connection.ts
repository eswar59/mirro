import { AccessError, requireAccess } from "@mirro/auth";
import type { Db } from "@mirro/db";
import { can } from "@mirro/shared";
import { CloseCode, Message, type Payload, decodeMessage, encodeMessage } from "@mirro/sync-client";
import type { WebSocket } from "ws";
import {
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";
import type { Room } from "./room";
import type { Rooms } from "./rooms";

const AUTH_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 30_000;
const MAX_BUFFERED_BYTES = 64 * 1024 * 1024;

const CLOSE_CODES = {
  401: CloseCode.Unauthorized,
  403: CloseCode.Forbidden,
  404: CloseCode.NotFound,
};

interface Deps {
  db: Db;
  rooms: Rooms;
  authSecret: string;
}

export function handleConnection(socket: WebSocket, boardId: string, deps: Deps): void {
  const authTimer = setTimeout(
    () => socket.close(CloseCode.Unauthorized, "No token sent"),
    AUTH_TIMEOUT_MS,
  );
  socket.on("error", () => socket.terminate());
  socket.on("close", () => clearTimeout(authTimer));

  socket.once("message", (data: Buffer) => {
    clearTimeout(authTimer);
    join(socket, boardId, data, deps).catch((error: unknown) => {
      if (error instanceof AccessError) {
        socket.close(CLOSE_CODES[error.status], error.message);
      } else {
        console.error("Join failed:", error);
        socket.close(1011, "Could not open the board");
      }
    });
  });
}

async function join(
  socket: WebSocket,
  boardId: string,
  firstMessage: Uint8Array,
  { db, rooms, authSecret }: Deps,
): Promise<void> {
  const access = await requireAccess(db, authSecret, readToken(firstMessage), boardId, "read");
  const room = await rooms.acquire(boardId);
  const leave = () => rooms.release(boardId);
  if (socket.readyState !== socket.OPEN) return leave();

  attach(socket, room, can(access.role, "edit"), leave);
  send(socket, Message.Ready, JSON.stringify(access));
  send(socket, Message.StateVector, Y.encodeStateVector(room.doc));
  const present = [...room.awareness.getStates().keys()];
  if (present.length > 0) {
    send(socket, Message.Awareness, encodeAwarenessUpdate(room.awareness, present));
  }
}

function readToken(data: Uint8Array): string {
  try {
    const message = decodeMessage(data);
    if (message.type === Message.Auth) return message.text();
  } catch {
    // Not one of our messages. Refused below.
  }
  throw new AccessError(401, "The first message must be the token");
}

function attach(socket: WebSocket, room: Room, canEdit: boolean, onLeave: () => void): void {
  const { doc, awareness } = room;
  const cursorIds = new Set<number>();
  let received = 0;
  let alive = true;

  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== socket) send(socket, Message.Update, update);
  };

  const onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === socket) {
      for (const id of added) cursorIds.add(id);
      for (const id of removed) cursorIds.delete(id);
      return;
    }
    const ids = [...added, ...updated, ...removed];
    send(socket, Message.Awareness, encodeAwarenessUpdate(awareness, ids));
  };

  const onMessage = (data: Uint8Array) => {
    const message = decodeMessage(data);
    switch (message.type) {
      case Message.StateVector:
        send(socket, Message.Update, Y.encodeStateAsUpdate(doc, message.bytes()));
        break;
      case Message.Update: {
        // Enforced here, not in the browser: read-only people cannot change the board.
        if (!canEdit) return;
        Y.applyUpdate(doc, message.bytes(), socket);
        const count = ++received;
        void room.saveSoon().then(() => send(socket, Message.Saved, count));
        break;
      }
      case Message.Awareness:
        applyAwarenessUpdate(awareness, message.bytes(), socket);
        break;
      default:
        throw new Error(`Unknown message type ${message.type}`);
    }
  };

  const ping = setInterval(() => {
    if (!alive) return socket.terminate();
    alive = false;
    socket.ping();
  }, PING_INTERVAL_MS);

  socket.on("pong", () => {
    alive = true;
  });
  socket.on("message", (data: Buffer) => {
    try {
      onMessage(data);
    } catch (error) {
      console.warn("Closing a connection after a bad message:", (error as Error).message);
      socket.close(1003, "Bad message");
    }
  });
  socket.once("close", () => {
    clearInterval(ping);
    doc.off("update", onDocUpdate);
    awareness.off("update", onAwarenessUpdate);
    removeAwarenessStates(awareness, [...cursorIds], null);
    onLeave();
  });
  doc.on("update", onDocUpdate);
  awareness.on("update", onAwarenessUpdate);
}

function send(socket: WebSocket, type: number, payload: Payload): void {
  if (socket.readyState !== socket.OPEN) return;
  // A client this far behind is dropped. It reconnects and catches up in one message.
  if (socket.bufferedAmount > MAX_BUFFERED_BYTES) return socket.terminate();
  socket.send(encodeMessage(type, payload));
}
