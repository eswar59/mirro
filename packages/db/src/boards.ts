import { asc, eq, inArray } from "drizzle-orm";
import * as Y from "yjs";
import type { Db } from "./client";
import { boardSnapshots, boardUpdates, boards } from "./schema";

export async function appendUpdate(db: Db, boardId: string, data: Uint8Array): Promise<void> {
  await db.insert(boardUpdates).values({ boardId, data });
}

/** Rebuilds a board: the snapshot, then every update row still in the table. */
export async function loadBoard(
  db: Db,
  boardId: string,
): Promise<{ doc: Y.Doc; pendingUpdates: number }> {
  // One consistent view. Otherwise a compaction between the two reads could
  // hide rows that are not in the snapshot we already read.
  const { snapshot, updates } = await db.transaction((tx) => readParts(tx, boardId), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
  return { doc: buildDoc(snapshot, updates), pendingUpdates: updates.length };
}

/**
 * Folds saved updates into the snapshot, in one transaction.
 * It deletes exactly the rows it read, never "everything up to seq N": a slower
 * transaction can commit a lower seq later, and that edit would be lost.
 */
export async function compactBoard(db: Db, boardId: string): Promise<number> {
  return db.transaction(async (tx) => {
    // Only one compaction per board at a time.
    await tx.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId)).for("no key update");
    const { snapshot, updates } = await readParts(tx, boardId);
    if (updates.length === 0) return 0;

    const doc = buildDoc(snapshot, updates);
    const data = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    await tx
      .insert(boardSnapshots)
      .values({ boardId, data })
      .onConflictDoUpdate({ target: boardSnapshots.boardId, set: { data, updatedAt: new Date() } });
    await tx.delete(boardUpdates).where(
      inArray(
        boardUpdates.seq,
        updates.map((u) => u.seq),
      ),
    );
    return updates.length;
  });
}

async function readParts(db: Db, boardId: string) {
  const [snapshot] = await db
    .select({ data: boardSnapshots.data })
    .from(boardSnapshots)
    .where(eq(boardSnapshots.boardId, boardId));
  const updates = await db
    .select({ seq: boardUpdates.seq, data: boardUpdates.data })
    .from(boardUpdates)
    .where(eq(boardUpdates.boardId, boardId))
    .orderBy(asc(boardUpdates.seq));
  return { snapshot, updates };
}

function buildDoc(snapshot: { data: Uint8Array } | undefined, updates: { data: Uint8Array }[]) {
  const doc = new Y.Doc();
  doc.transact(() => {
    if (snapshot) Y.applyUpdate(doc, snapshot.data);
    for (const update of updates) Y.applyUpdate(doc, update.data);
  });
  return doc;
}
