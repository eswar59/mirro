import { setTimeout as sleep } from "node:timers/promises";
import { type Db, appendUpdate, compactBoard, loadBoard } from "@mirro/db";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

const SAVE_DELAY_MS = 50;
const RETRY_DELAY_MS = 1_000;

/** One live board: the document in memory plus everything needed to save it. */
export class Room {
  readonly awareness: Awareness;
  /**
   * Which connection last sent each cursor (by Yjs client id). A browser that
   * reconnects keeps its client id, so its old, dying connection must not
   * remove the cursor the new one now owns.
   */
  readonly cursorOwners = new Map<number, unknown>();
  private unsaved: Uint8Array[] = [];
  private writing = false;
  private currentSave: Promise<void> = Promise.resolve();
  private nextSave: Promise<void> | null = null;
  private soon: Promise<void> | null = null;
  private destroyed = false;

  private constructor(
    private readonly db: Db,
    readonly boardId: string,
    readonly doc: Y.Doc,
    private savedRows: number,
    private readonly compactAfter: number,
  ) {
    this.awareness = new Awareness(doc);
    this.awareness.setLocalState(null); // the server has no cursor
    doc.on("update", (update: Uint8Array) => {
      this.unsaved.push(update);
      void this.saveSoon();
    });
  }

  static async load(db: Db, boardId: string, compactAfter: number): Promise<Room> {
    const { doc, pendingUpdates } = await loadBoard(db, boardId);
    return new Room(db, boardId, doc, pendingUpdates, compactAfter);
  }

  /**
   * Saves now. Resolves once every edit made so far is in the database, and
   * rejects if the write fails. Callers that arrive while a write is running
   * share the next one, so 100 parallel requests need only a few inserts.
   */
  save(): Promise<void> {
    this.nextSave ??= this.currentSave
      .catch(() => {})
      .then(() => {
        this.currentSave = this.nextSave!;
        this.nextSave = null;
        return this.writeUnsaved();
      });
    return this.nextSave;
  }

  /** Saves after a short wait, so a drag becomes a few rows. Retries until it works. */
  saveSoon(): Promise<void> {
    this.soon ??= sleep(SAVE_DELAY_MS).then(async () => {
      this.soon = null;
      while (!this.destroyed) {
        try {
          return await this.save();
        } catch {
          await sleep(RETRY_DELAY_MS);
        }
      }
    });
    return this.soon;
  }

  get hasUnsaved(): boolean {
    return this.writing || this.unsaved.length > 0;
  }

  async compact(): Promise<void> {
    this.savedRows = 0;
    await compactBoard(this.db, this.boardId);
  }

  destroy(): void {
    this.destroyed = true;
    this.awareness.destroy();
    this.doc.destroy();
  }

  private async writeUnsaved(): Promise<void> {
    if (this.unsaved.length === 0) return;
    const batch = this.unsaved;
    this.unsaved = [];
    this.writing = true;
    try {
      await appendUpdate(this.db, this.boardId, Y.mergeUpdates(batch));
    } catch (error) {
      // Put the edits back so that nothing is lost while the database is down.
      this.unsaved = [...batch, ...this.unsaved];
      console.error(`Saving board ${this.boardId} failed, will retry:`, error);
      throw error;
    } finally {
      this.writing = false;
    }
    if (++this.savedRows >= this.compactAfter) {
      this.compact().catch((error) => console.error("Compaction failed:", error));
    }
  }
}
