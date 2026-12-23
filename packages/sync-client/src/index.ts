import { type Role, can } from "@mirro/shared";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { CloseCode, Message, decodeMessage, encodeMessage } from "./protocol";

export * from "./protocol";

export interface Identity {
  userId: string;
  name: string;
  role: Role;
}

export interface SyncState {
  /** denied = the server refused us, so we stop retrying. */
  connection: "connecting" | "online" | "offline" | "denied";
  /** True when every local edit is in the server's database. */
  saved: boolean;
  me: Identity | null;
}

interface Options {
  /** For example ws://localhost:4001 */
  url: string;
  boardId: string;
  token: string;
  doc?: Y.Doc;
}

const MAX_RETRY_MS = 10_000;

// Only an explicit "false" counts, because Node.js has no such setting.
const hasNetwork = () => globalThis.navigator?.onLine !== false;

/** Keeps one Y.Doc in sync with the server, and reconnects on its own. */
export class BoardClient {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  state: SyncState = { connection: "offline", saved: true, me: null };

  private socket: WebSocket | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private stopped = true;
  private sent = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: Options) {
    this.doc = options.doc ?? new Y.Doc();
    this.awareness = new Awareness(this.doc);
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
      if (this.socket === socket) this.onClosed(event.code);
    };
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

  destroy(): void {
    this.disconnect();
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
      case Message.Ready:
        this.failures = 0;
        this.setState({ connection: "online", me: JSON.parse(message.text()) as Identity });
        this.send(Message.StateVector, Y.encodeStateVector(this.doc));
        if (this.awareness.getLocalState()) {
          this.send(Message.Awareness, encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
        }
        break;
      case Message.StateVector:
        // Sends everything the server lacks, including edits made offline.
        this.sendUpdate(Y.encodeStateAsUpdate(this.doc, message.bytes()));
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
    }
  }

  private onClosed(code: number): void {
    this.socket = null;
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    removeAwarenessStates(this.awareness, others, this);
    if (Object.values<number>(CloseCode).includes(code)) {
      this.stopped = true;
      this.setState({ connection: "denied" });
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
    if (origin === this) return;
    this.setState({ saved: false });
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
    const { me, connection } = this.state;
    if (connection !== "online" || !me || !can(me.role, "edit")) return;
    this.sent++;
    this.send(Message.Update, update);
  }

  private send(type: number, payload: Uint8Array): void {
    if (this.state.connection !== "online" || this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(encodeMessage(type, payload));
  }

  private setState(change: Partial<SyncState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}
