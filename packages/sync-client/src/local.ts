/** What this device has kept of one board. */
export interface LocalCopy {
  updates: Uint8Array[];
  /** False when some edits made here had not reached the server's database yet. */
  saved: boolean;
}

/** A copy of one board on this device, so edits survive a closed tab. */
export interface LocalStore {
  load(): Promise<LocalCopy>;
  append(update: Uint8Array): Promise<void>;
  /** Swaps every stored update for one that holds them all. */
  replace(update: Uint8Array): Promise<void>;
  setSaved(saved: boolean): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = "mirro";
const UPDATES = "updates";
const BOARDS = "boards";

interface UpdateRow {
  boardId: string;
  update: Uint8Array;
}

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(UPDATES, { autoIncrement: true }).createIndex("board", "boardId");
      db.createObjectStore(BOARDS, { keyPath: "boardId" });
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab wants to delete the database (logout): let it.
      db.onversionchange = () => {
        db.close();
        opening = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

async function write(work: (updates: IDBObjectStore, boards: IDBObjectStore) => void): Promise<void> {
  const tx = (await open()).transaction([UPDATES, BOARDS], "readwrite");
  work(tx.objectStore(UPDATES), tx.objectStore(BOARDS));
  await finished(tx);
}

function deleteRows(updates: IDBObjectStore, boardId: string): void {
  const keys = updates.index("board").getAllKeys(IDBKeyRange.only(boardId));
  keys.onsuccess = () => {
    for (const key of keys.result) updates.delete(key);
  };
}

/** The browser's IndexedDB. One database for all boards, rows keyed by board id. */
export function indexedDbStore(boardId: string): LocalStore {
  return {
    async load() {
      const tx = (await open()).transaction([UPDATES, BOARDS], "readonly");
      const rows = tx.objectStore(UPDATES).index("board").getAll(IDBKeyRange.only(boardId));
      const meta = tx.objectStore(BOARDS).get(boardId);
      await finished(tx);
      return {
        updates: (rows.result as UpdateRow[]).map((row) => row.update),
        saved: (meta.result as { saved: boolean } | undefined)?.saved ?? true,
      };
    },
    append: (update) => write((updates) => void updates.add({ boardId, update } satisfies UpdateRow)),
    replace: (update) =>
      write((updates) => {
        deleteRows(updates, boardId);
        updates.add({ boardId, update } satisfies UpdateRow);
      }),
    setSaved: (saved) => write((_, boards) => void boards.put({ boardId, saved })),
    clear: () =>
      write((updates, boards) => {
        deleteRows(updates, boardId);
        boards.delete(boardId);
      }),
  };
}

/** Deletes every board copy on this device. Called on logout, so the next person cannot read them. */
export function clearLocalBoards(): Promise<void> {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    // A tab with an old version still open: the delete finishes when it closes.
    request.onblocked = () => resolve();
  });
}
