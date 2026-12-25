import { type BoardObject, createObject, deleteObject, updateObject } from "@mirro/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BoardEditor } from "../src/canvas/editor";
import { type Rect, boundsOf, hitTest, intersects } from "../src/canvas/geometry";
import { CELL, SpatialIndex } from "../src/canvas/spatial";

function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomRect(next: () => number): Rect {
  const roll = next();
  // Mostly small, some on cell edges, some huge enough to skip the grid.
  const size = roll < 0.1 ? 0 : roll < 0.9 ? next() * 400 : next() * 20 * CELL;
  const x = roll > 0.45 && roll < 0.5 ? Math.round(next() * 10) * CELL : (next() - 0.5) * 8000;
  return { x, y: (next() - 0.5) * 8000, w: size, h: next() * size };
}

describe("spatial index", () => {
  it("finds exactly what a brute-force check finds, through adds, moves and deletes", () => {
    const next = random(18);
    const index = new SpatialIndex();
    const rects = new Map<string, Rect>();
    for (let round = 0; round < 3000; round++) {
      const id = `o${Math.floor(next() * 600)}`;
      if (next() < 0.15) {
        index.delete(id);
        rects.delete(id);
      } else {
        const r = randomRect(next);
        index.set(id, r);
        rects.set(id, r);
      }
      if (round % 25 === 0) {
        const area = randomRect(next);
        const brute = [...rects].filter(([, r]) => intersects(r, area)).map(([id]) => id);
        expect([...index.query(area)].sort()).toEqual(brute.sort());
      }
    }
    expect(index.size).toBe(rects.size);
  });

  it("finds an object whose edge lies exactly on a cell edge, from either side", () => {
    const index = new SpatialIndex();
    index.set("a", { x: 0, y: 0, w: CELL, h: CELL });
    expect([...index.query({ x: CELL, y: CELL, w: 10, h: 10 })]).toEqual(["a"]);
    expect([...index.query({ x: -10, y: -10, w: 10, h: 10 })]).toEqual(["a"]);
    expect(index.query({ x: CELL + 1, y: 0, w: 10, h: 10 }).size).toBe(0);
  });

  it("answers a query bigger than the whole board", () => {
    const index = new SpatialIndex();
    index.set("a", { x: 10, y: 10, w: 5, h: 5 });
    index.set("b", { x: -9000, y: 9000, w: 5, h: 5 });
    expect([...index.query({ x: -1e7, y: -1e7, w: 2e7, h: 2e7 })].sort()).toEqual(["a", "b"]);
  });

  it("forgets everything on clear", () => {
    const index = new SpatialIndex();
    index.set("a", { x: 0, y: 0, w: 10, h: 10 });
    index.set("big", { x: 0, y: 0, w: 100 * CELL, h: 100 * CELL });
    index.clear();
    expect(index.size).toBe(0);
    expect(index.query({ x: 0, y: 0, w: 10, h: 10 }).size).toBe(0);
  });
});

describe("editor with the index", () => {
  function board(seed: number) {
    const next = random(seed);
    const doc = new Y.Doc();
    const ids: string[] = [];
    for (let i = 0; i < 300; i++) {
      const roll = next();
      const at = { x: Math.round((next() - 0.5) * 4000), y: Math.round((next() - 0.5) * 4000) };
      if (roll < 0.15 && ids.length > 2) {
        const from = ids[Math.floor(next() * ids.length)]!;
        const to = ids[Math.floor(next() * ids.length)]!;
        ids.push(createObject(doc, { type: "connector", ...at, w: 50, h: 50, from, to }));
      } else {
        const type = roll < 0.25 ? "frame" : roll < 0.5 ? "ellipse" : "sticky";
        ids.push(createObject(doc, { type, ...at, w: 40 + Math.round(next() * 300), h: 40 + Math.round(next() * 200) }));
      }
    }
    return { doc, ids, next, editor: new BoardEditor(doc) };
  }

  const brute = (editor: BoardEditor, area: Rect) =>
    editor.ordered.filter((o) => intersects(boundsOf(o, editor.lookup), area)).map((o) => o.id);

  it("returns, back to front, everything a brute-force check finds, after remote moves and deletes", () => {
    const { doc, ids, next, editor } = board(7);
    for (let round = 0; round < 60; round++) {
      const id = ids[Math.floor(next() * ids.length)]!;
      if (round % 10 === 9) deleteObject(doc, id);
      else updateObject(doc, id, { x: Math.round((next() - 0.5) * 4000), y: Math.round((next() - 0.5) * 4000) });
      const area = { x: (next() - 0.5) * 4000, y: (next() - 0.5) * 4000, w: next() * 1500, h: next() * 1500 };
      const found = editor.inArea(area).map((o) => o.id);
      // Frames reach a little further (their title), so found may hold extra frames only.
      const order = new Map(editor.ordered.map((o, i) => [o.id, i]));
      expect(found.map((id) => order.get(id)!)).toEqual([...found.map((id) => order.get(id)!)].sort((a, b) => a - b));
      expect(found).toEqual(expect.arrayContaining(brute(editor, area)));
      for (const extra of found.filter((id) => !brute(editor, area).includes(id))) {
        expect(editor.lookup(extra)?.type).toBe("frame");
      }
    }
  });

  it("follows a connector when only the object it is attached to moves", () => {
    const doc = new Y.Doc();
    const a = createObject(doc, { type: "sticky", x: 0, y: 0, w: 100, h: 100 });
    const b = createObject(doc, { type: "sticky", x: 300, y: 0, w: 100, h: 100 });
    const line = createObject(doc, { type: "connector", x: 0, y: 0, w: 0, h: 0, from: a, to: b });
    const editor = new BoardEditor(doc);
    updateObject(doc, b, { x: 5000, y: 5000 });
    const far = { x: 4000, y: 4000, w: 100, h: 100 };
    expect(editor.inArea(far).map((o: BoardObject) => o.id)).toContain(line);
  });

  it("clicks the same object a brute-force hit test picks", () => {
    const { next, editor } = board(11);
    for (let round = 0; round < 200; round++) {
      const p = { x: (next() - 0.5) * 4000, y: (next() - 0.5) * 4000 };
      const expected = hitTest(editor.ordered, p, 8, editor.lookup);
      editor.pointerDown(p);
      editor.pointerUp();
      expect(editor.selection.map((o) => o.id)).toEqual(expected ? [expected.id] : []);
    }
  });
});
