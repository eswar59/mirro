import { type Role, can } from "@mirro/shared";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";
import type { LocalStore } from "./local";
import { CloseCode, Message, decodeMessage, encodeMessage } from "./protocol";

export * from "./local";
export * from "./protocol";

export interface Identity {
  userId: string;
  name: string;
  role: Role;
}

export interface SyncState {
  /** denied = the server refused us, so we stop retrying. */
  connection: "connecting" | "online" | "offline" | "denied";
  /** The server's reason, when connection is denied. */
  deniedReason: string | null;
  /** True when every local edit is in the server's database. */
  saved: boolean;
  /** True when edits are also kept on this device, so closing the tab does not lose them. */
  onDevice: boolean;
  /**
   * Edits made here were thrown away because this person can no longer edit the
   * board. The local copy is already cleared: open the board again to see the saved version.
   */
  refused: boolean;
  me: Identity | null;
  /** Goes up when comments on this board may have changed: fetch them again. */
  commentsVersion: number;
  /** Goes up when this person may have new notifications. */
  notificationsVersion: number;
}

interface Options {
  /** For example ws://localhost:4001 */
  url: string;
  boardId: string;
  token: string;
  doc?: Y.Doc;
  /** Where to keep a copy of the board on this device. */
  store?: LocalStore;
}

const MAX_RETRY_MS = 10_000;
/** After this many stored updates, they are merged into one. */
const COMPACT_AFTER = 300;
/** Origin of updates read from the copy on this device. */
const FROM_DEVICE = Symbol("from this device");

// Only an explicit "false" counts, because Node.js has no such setting.
const hasNetwork = () => globalThis.navigator?.onLine !== false;

/** Keeps one Y.Doc in sync with the server, and reconnects on its own. */
export class BoardClient {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  state: SyncState = {
    connection: "offline",
    deniedReason: null,
    saved: true,
    onDevice: false,
    refused: false,
    me: null,
    commentsVersion: 0,
    notificationsVersion: 0,
  };
  /** Resolves once the copy on this device is in the doc. connect() waits for it. */
  readonly ready: Promise<void>;

  private socket: WebSocket | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private stopped = true;
  private sent = 0;
  private readonly listeners = new Set<() => void>();
  private store: LocalStore | undefined;
  private loaded = false;
  private writes: Promise<void> = Promise.resolve();
  private queued: Uint8Array[] = [];
  private stored = 0;

  constructor(private readonly options: Options) {
    this.doc = options.doc ?? new Y.Doc();
    this.awareness = new Awareness(this.doc);
    this.store = options.store;
    this.ready = this.loadLocal();
    this.doc.on("update", this.onDocUpdate);
    this.awareness.on("update", this.onAwarenessUpdate);
    if (typeof window !== "undefined") {
      window.addEventListener("offline", this.onNetworkLost);
      window.addEventListener("online", this.onNetworkBack);
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  connect(): void {
    this.stopped = false;
    if (!this.loaded) {
      void this.ready.then(() => {
        if (!this.stopped) this.connect();
      });
      return;
    }
    if (this.socket) return;
    clearTimeout(this.retryTimer);
    if (!hasNetwork()) return; // onNetworkBack connects again
    this.setState({ connection: "connecting" });

    const { url, boardId, token } = this.options;
    const socket = new WebSocket(`${url}/boards/${encodeURIComponent(boardId)}`);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.sent = 0;
    socket.onopen = () => socket.send(encodeMessage(Message.Auth, token));
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      try {
        this.receive(new Uint8Array(event.data as ArrayBuffer));
      } catch (error) {
        console.error("Bad message from sync server", error);
        socket.close();
      }
    };
    socket.onclose = (event) => {
      if (this.socket === socket) this.onClosed(event.code, event.reason);
    };
  }

  /**
   * Applies the board as the server sent it in the page, so it can be drawn before the
   * WebSocket is open. Treated like an update from the server: kept, never sent back.
   */
  seed(update: Uint8Array): void {
    Y.applyUpdate(this.doc, update, this);
  }

  /** Go offline. Local edits still work and merge on the next connect(). */
  disconnect(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    const socket = this.socket;
    if (!socket) return;
    this.onClosed(1000);
    socket.close();
  }

  /** Resolves when everything so far is written to this device. */
  flushed(): Promise<void> {
    return this.writes;
  }

  destroy(): void {
    this.disconnect();
    this.store = undefined;
    if (typeof window !== "undefined") {
      window.removeEventListener("offline", this.onNetworkLost);
      window.removeEventListener("online", this.onNetworkBack);
    }
    this.doc.off("update", this.onDocUpdate);
    this.awareness.off("update", this.onAwarenessUpdate);
    this.awareness.destroy();
    this.listeners.clear();
  }

  private receive(data: Uint8Array): void {
    const message = decodeMessage(data);
    switch (message.type) {
      case Message.Ready: {
        this.failures = 0;
        const me = JSON.parse(message.text()) as Identity;
        // Changes may have been missed while offline, so comments and notifications are fetched again too.
        this.setState({
          connection: "online",
          me,
          commentsVersion: this.state.commentsVersion + 1,
          notificationsVersion: this.state.notificationsVersion + 1,
        });
        // Edits from before, maybe made offline, that the server will now refuse.
        if (!can(me.role, "edit") && !this.state.saved) return this.refuse();
        this.send(Message.StateVector, Y.encodeStateVector(this.doc));
        // Always, even "no cursor": a cursor left over from before the reconnect must disappear for others.
        this.send(Message.Awareness, encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
        break;
      }
      case Message.StateVector:
        // Sends everything the server lacks, including edits made offline.
        if (this.canEdit()) this.sendUpdate(Y.encodeStateAsUpdate(this.doc, message.bytes()));
        break;
      case Message.Update:
        Y.applyUpdate(this.doc, message.bytes(), this);
        break;
      case Message.Awareness:
        applyAwarenessUpdate(this.awareness, message.bytes(), this);
        break;
      case Message.Saved:
        this.setState({ saved: message.number() === this.sent });
        break;
      case Message.Refused:
        this.refuse();
        break;
      case Message.Changed: {
        const change = message.text();
        if (change === "comments") this.setState({ commentsVersion: this.state.commentsVersion + 1 });
        if (change === "notifications") this.setState({ notificationsVersion: this.state.notificationsVersion + 1 });
        break;
      }
    }
  }

  /** Reads the copy on this device into the doc, before the first connect. */
  private async loadLocal(): Promise<void> {
    try {
      if (!this.store) return;
      const copy = await this.store.load();
      if (copy.updates.length > 0) Y.applyUpdate(this.doc, Y.mergeUpdates(copy.updates), FROM_DEVICE);
      this.stored = copy.updates.length;
      this.setState({ saved: copy.saved, onDevice: true });
      if (this.stored > COMPACT_AFTER) this.compact();
    } catch (error) {
      this.storeFailed(error);
    } finally {
      this.loaded = true;
    }
  }

  /**
   * The server will not take these edits. They cannot be taken out of this doc
   * (a CRDT only adds), so the copy on this device is deleted and the person is
   * told. Opening the board again shows the saved version.
   */
  private refuse(): void {
    if (this.state.refused) return;
    const store = this.store;
    this.store = undefined;
    const cleared = store ? this.queue(() => store.clear()) : Promise.resolve();
    void cleared.then(() => this.setState({ refused: true, saved: true }));
  }

  private canEdit(): boolean {
    const { me } = this.state;
    return me !== null && can(me.role, "edit");
  }

  private queue(write: () => Promise<void>): Promise<void> {
    this.writes = this.writes.then(write).catch((error: unknown) => this.storeFailed(error));
    return this.writes;
  }

  /** Many updates a second while typing: they are merged and written together. */
  private keep(update: Uint8Array): void {
    const store = this.store;
    if (!store) return;
    this.queued.push(update);
    if (this.queued.length > 1) return;
    void this.queue(async () => {
      const batch = this.queued.splice(0);
      await store.append(batch.length === 1 ? batch[0]! : Y.mergeUpdates(batch));
      if (++this.stored > COMPACT_AFTER) this.compact();
    });
  }

  private compact(): void {
    const store = this.store;
    if (!store) return;
    this.stored = 1;
    // Updates queued after this are already inside it. Writing them again is harmless: Yjs ignores repeats.
    void this.queue(() => store.replace(Y.encodeStateAsUpdate(this.doc)));
  }

  private storeFailed(error: unknown): void {
    console.warn("Could not keep the board on this device:", (error as Error)?.message ?? error);
    this.store = undefined;
    this.setState({ onDevice: false });
  }

  private onClosed(code: number, reason = ""): void {
    this.socket = null;
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    removeAwarenessStates(this.awareness, others, this);
    if (Object.values<number>(CloseCode).includes(code)) {
      this.stopped = true;
      // No access any more: nothing kept here can be sent, and it should not stay on this device.
      const store = this.store;
      this.store = undefined;
      if (store) void this.queue(() => store.clear());
      this.setState({ connection: "denied", deniedReason: reason || null, onDevice: false });
      return;
    }
    this.setState({ connection: "offline" });
    if (this.stopped) return;
    // The random part stops every browser from reconnecting at the same moment.
    const delay = Math.min(MAX_RETRY_MS, 250 * 2 ** this.failures++) * (0.5 + Math.random() / 2);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  // Without this, a dead connection can look alive for minutes after Wi-Fi drops.
  private onNetworkLost = (): void => {
    const { socket } = this;
    if (!socket) return;
    this.onClosed(1006);
    socket.close();
  };

  private onNetworkBack = (): void => {
    this.failures = 0;
    if (!this.stopped) this.connect();
  };

  private onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === FROM_DEVICE) return;
    this.keep(update);
    if (origin === this) return;
    this.setState({ saved: false });
    if (this.state.connection === "online" && this.state.me && !this.canEdit()) return this.refuse();
    this.sendUpdate(update);
  };

  private onAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (origin === this) return;
    const ids = [...changes.added, ...changes.updated, ...changes.removed];
    if (ids.includes(this.doc.clientID)) {
      this.send(Message.Awareness, encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
    }
  };

  private sendUpdate(update: Uint8Array): void {
    if (this.state.connection !== "online" || !this.canEdit()) return;
    this.sent++;
    this.send(Message.Update, update);
  }

  private send(type: number, payload: Uint8Array): void {
    if (this.state.connection !== "online" || this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(encodeMessage(type, payload));
  }

  private setState(change: Partial<SyncState>): void {
    const store = this.store;
    if (store && this.loaded && change.saved !== undefined && change.saved !== this.state.saved) {
      const saved = change.saved;
      void this.queue(() => store.setSaved(saved));
    }
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}
