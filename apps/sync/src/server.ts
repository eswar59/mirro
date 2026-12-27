import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Db } from "@mirro/db";
import { WebSocketServer } from "ws";
import { handleConnection } from "./connection";
import { Connections } from "./connections";
import { createHttpHandler } from "./http";
import { type RoomOptions, Rooms } from "./rooms";

export interface SyncServerOptions extends Partial<RoomOptions> {
  db: Db;
  authSecret: string;
  internalSecret: string;
  port: number;
  /** How often open connections look up their role again. */
  accessCheckMs?: number;
}

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export async function startSyncServer(options: SyncServerOptions) {
  const { db, authSecret, internalSecret, port } = options;
  const rooms = new Rooms(db, {
    unloadAfterMs: options.unloadAfterMs ?? 30_000,
    compactAfter: options.compactAfter ?? 200,
    autoVersionMs: options.autoVersionMs ?? 10 * 60_000,
  });
  const connections = new Connections();
  const accessCheckMs = options.accessCheckMs ?? 60_000;
  const http = createServer(createHttpHandler({ db, rooms, connections, internalSecret }));
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    // A board's first download is mostly repeated field names: compressed it is about 3x smaller.
    // Small messages (cursors, single edits) are sent as they are, so they gain no delay.
    perMessageDeflate: {
      threshold: 1024,
      zlibDeflateOptions: { level: 3 },
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
    },
  });

  http.on("upgrade", (req, socket, head) => {
    const match = /^\/boards\/([\w-]+)$/.exec(new URL(req.url ?? "/", "http://sync").pathname);
    if (!match) return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) =>
      handleConnection(ws, match[1]!, { db, rooms, connections, authSecret, accessCheckMs }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject).listen(port, resolve);
  });

  let closing: Promise<void> | undefined;
  return {
    port: (http.address() as AddressInfo).port,
    rooms,
    /** Stops taking edits, then saves everything. Safe to call twice. */
    close(): Promise<void> {
      closing ??= (async () => {
        const stopped = new Promise((resolve) => http.close(resolve));
        for (const ws of sockets.clients) ws.terminate();
        http.closeAllConnections();
        await stopped;
        await rooms.close();
      })();
      return closing;
    },
  };
}
