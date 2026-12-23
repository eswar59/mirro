import type { Db } from "@mirro/db";
import { Room } from "./room";

interface Entry {
  room: Promise<Room>;
  /** Connections and requests using the room right now. */
  users: number;
  unloadTimer?: NodeJS.Timeout;
}

export interface RoomOptions {
  /** How long an empty board stays in memory. */
  unloadAfterMs: number;
  /** Compact after this many saved rows. */
  compactAfter: number;
}

/** Makes sure that each board has exactly one document in memory. */
export class Rooms {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly db: Db,
    private readonly options: RoomOptions,
  ) {}

  /** Every acquire needs one release. */
  async acquire(boardId: string): Promise<Room> {
    let entry = this.entries.get(boardId);
    if (!entry) {
      // Stored before the load finishes, so people joining together share it.
      entry = { room: Room.load(this.db, boardId, this.options.compactAfter), users: 0 };
      this.entries.set(boardId, entry);
    }
    clearTimeout(entry.unloadTimer);
    entry.users++;
    try {
      return await entry.room;
    } catch (error) {
      if (this.entries.get(boardId) === entry) this.entries.delete(boardId);
      throw error;
    }
  }

  release(boardId: string): void {
    const entry = this.entries.get(boardId);
    if (!entry || --entry.users > 0) return;
    this.scheduleUnload(boardId, entry);
  }

  async use<T>(boardId: string, work: (room: Room) => Promise<T>): Promise<T> {
    const room = await this.acquire(boardId);
    try {
      return await work(room);
    } finally {
      this.release(boardId);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  /** Saves every board. Used on shutdown. */
  async close(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    const results = await Promise.allSettled(
      entries.map(async (entry) => {
        clearTimeout(entry.unloadTimer);
        const room = await entry.room;
        try {
          await room.save();
        } finally {
          room.destroy();
        }
      }),
    );
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  }

  private scheduleUnload(boardId: string, entry: Entry): void {
    clearTimeout(entry.unloadTimer);
    entry.unloadTimer = setTimeout(() => {
      this.unload(boardId, entry).catch((error) => {
        console.error(`Unloading board ${boardId} failed, will retry:`, error);
        if (this.isIdle(boardId, entry)) this.scheduleUnload(boardId, entry);
      });
    }, this.options.unloadAfterMs);
  }

  private async unload(boardId: string, entry: Entry): Promise<void> {
    const room = await entry.room;
    await room.save();
    await room.compact();
    // Someone may have joined while we were saving. The room is removed only if
    // it is still empty, so a second copy can never be loaded beside it.
    if (!this.isIdle(boardId, entry) || room.hasUnsaved) return;
    clearTimeout(entry.unloadTimer);
    this.entries.delete(boardId);
    room.destroy();
  }

  private isIdle(boardId: string, entry: Entry): boolean {
    return entry.users === 0 && this.entries.get(boardId) === entry;
  }
}
