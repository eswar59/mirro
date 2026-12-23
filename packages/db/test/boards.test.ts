import { createObject, listObjects, updateObject } from "@mirro/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type Db, appendUpdate, compactBoard, createEvalBoard, loadBoard, schema } from "../src";
import { createTestDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;
let boardId: string;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());
beforeEach(async () => {
  ({ boardId } = await createEvalBoard(db));
});

/** Makes edits and returns the doc plus one update per edit. */
function edits(count: number) {
  const doc = new Y.Doc();
  const updates: Uint8Array[] = [];
  doc.on("update", (u: Uint8Array) => updates.push(u));
  for (let i = 0; i < count; i++) createObject(doc, { type: "sticky", x: i, text: `note ${i}` });
  return { doc, updates };
}

const sorted = (doc: Y.Doc) => listObjects(doc).sort((a, b) => a.id.localeCompare(b.id));
const load = async (id = boardId) => sorted((await loadBoard(db, id)).doc);
const rowsLeft = () => db.$count(schema.boardUpdates, eq(schema.boardUpdates.boardId, boardId));

describe("board persistence", () => {
  it("loads a new board as empty", async () => {
    expect(await load()).toEqual([]);
  });

  it("rebuilds the same board before and after compaction", async () => {
    const { doc, updates } = edits(20);
    for (const u of updates) await appendUpdate(db, boardId, u);
    expect(await load()).toEqual(sorted(doc));

    expect(await compactBoard(db, boardId)).toBe(20);
    expect(await rowsLeft()).toBe(0);
    expect(await load()).toEqual(sorted(doc));
  });

  it("keeps edits saved after a compaction, and compacts again", async () => {
    const { doc, updates } = edits(2);
    await appendUpdate(db, boardId, updates[0]!);
    await compactBoard(db, boardId);
    await appendUpdate(db, boardId, updates[1]!);
    expect(await load()).toEqual(sorted(doc));
    await compactBoard(db, boardId);
    expect(await load()).toEqual(sorted(doc));
    expect(await compactBoard(db, boardId)).toBe(0);
  });

  it("keeps a lower-numbered edit that commits after compaction", async () => {
    const { doc, updates } = edits(2);
    await db.insert(schema.boardUpdates).values({ seq: 1_000_000, boardId, data: updates[1]! });
    await compactBoard(db, boardId);
    await db.insert(schema.boardUpdates).values({ seq: 999_999, boardId, data: updates[0]! });
    expect(await load()).toEqual(sorted(doc));
  });

  it("leaves everything untouched when compaction fails halfway", async () => {
    const { doc, updates } = edits(3);
    for (const u of updates) await appendUpdate(db, boardId, u);
    await db.execute(sql`
      CREATE FUNCTION fail_delete() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'disk on fire'; END $$`);
    await db.execute(sql`
      CREATE TRIGGER fail_delete BEFORE DELETE ON board_updates
      FOR EACH ROW EXECUTE FUNCTION fail_delete()`);
    try {
      await expect(compactBoard(db, boardId)).rejects.toThrow();
    } finally {
      await db.execute(sql`DROP FUNCTION fail_delete CASCADE`);
    }
    expect(await rowsLeft()).toBe(3);
    expect(await db.$count(schema.boardSnapshots, eq(schema.boardSnapshots.boardId, boardId))).toBe(0);
    expect(await load()).toEqual(sorted(doc));
  });

  it("never mixes boards", async () => {
    const other = await createEvalBoard(db);
    const { doc, updates } = edits(1);
    await appendUpdate(db, boardId, updates[0]!);
    await compactBoard(db, other.boardId);
    expect(await load(other.boardId)).toEqual([]);
    expect(await load()).toEqual(sorted(doc));
  });

  it("stores binary data unchanged when the bytes are a slice of a larger buffer", async () => {
    const { doc, updates } = edits(1);
    updateObject(doc, sorted(doc)[0]!.id, { text: "caf\u00e9 \u{1F600}" });
    const padded = new Uint8Array([9, 9, ...Y.mergeUpdates(updates), 9]);
    await appendUpdate(db, boardId, padded.subarray(2, -1));
    expect(await load()).toEqual(sorted(doc));
  });
});
