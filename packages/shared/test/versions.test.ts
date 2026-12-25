import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createObject, deleteObject, getObject, listObjects, objectsOf, updateObject } from "../src/board";
import { loadObjects, restoreObjects, validObjects } from "../src/versions";

const sorted = (doc: Y.Doc) => listObjects(doc).sort((a, b) => a.id.localeCompare(b.id));
const sync = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
};

describe("restoreObjects", () => {
  it("brings back deleted objects with their ids, removes newer ones and undoes changes", () => {
    const doc = new Y.Doc();
    const kept = createObject(doc, { type: "sticky", x: 10, text: "first idea" });
    const gone = createObject(doc, { type: "rect", x: 300, text: "box" });
    const arrow = createObject(doc, { type: "connector", from: kept, to: gone, w: -50, h: 20 });
    const version = listObjects(doc);

    deleteObject(doc, gone);
    deleteObject(doc, arrow);
    updateObject(doc, kept, { x: 99, text: "first idea, edited", color: "#ff0000" });
    const newer = createObject(doc, { type: "ellipse" });

    expect(restoreObjects(doc, version)).toEqual({ created: 2, updated: 1, deleted: 1 });
    expect(sorted(doc)).toEqual([...version].sort((a, b) => a.id.localeCompare(b.id)));
    expect(getObject(doc, newer)).toBeUndefined();
    expect(objectsOf(doc).get(kept)?.has("color")).toBe(false);
  });

  it("writes nothing when the board already equals the version", () => {
    const doc = new Y.Doc();
    createObject(doc, { type: "sticky", text: "same" });
    let updates = 0;
    doc.on("update", () => updates++);
    expect(restoreObjects(doc, listObjects(doc))).toEqual({ created: 0, updated: 0, deleted: 0 });
    expect(updates).toBe(0);
  });

  it("is one edit that people who changed the board meanwhile also end up with", () => {
    const [server, ana] = [new Y.Doc(), new Y.Doc()];
    const note = createObject(server, { type: "sticky", text: "v1" });
    sync(server, ana);
    const version = listObjects(server);

    updateObject(ana, note, { text: "v2 by Ana" });
    createObject(ana, { type: "rect" });
    sync(server, ana);
    // Ana keeps editing offline while the restore happens.
    updateObject(ana, note, { y: 500 });
    restoreObjects(server, version);
    sync(server, ana);

    expect(sorted(ana)).toEqual(sorted(server));
    expect(listObjects(server)).toHaveLength(1);
    expect(getObject(server, note)?.text).toBe("v1");
  });

  it("can itself be reversed by restoring the board as it was before", () => {
    const doc = new Y.Doc();
    createObject(doc, { type: "sticky", text: "old" });
    const version = listObjects(doc);
    createObject(doc, { type: "rect", text: "new work" });
    const before = listObjects(doc);
    restoreObjects(doc, version);
    restoreObjects(doc, before);
    expect(sorted(doc)).toEqual([...before].sort((a, b) => a.id.localeCompare(b.id)));
  });

  it("skips stored objects that are not valid, and writes the rest", () => {
    const doc = new Y.Doc();
    const result = restoreObjects(doc, [
      { id: "ok", type: "sticky", x: 1, y: 2, w: 3, h: 4, z: 1, text: "fine" },
      { id: "bad", type: "spaceship", x: 0 },
      { type: "rect" },
      null,
    ]);
    expect(result.created).toBe(1);
    expect(listObjects(doc).map((o) => o.id)).toEqual(["ok"]);
  });
});

describe("loadObjects and validObjects", () => {
  it("fills an empty document with the same objects", () => {
    const source = new Y.Doc();
    createObject(source, { type: "frame", text: "Plan" });
    createObject(source, { type: "text", text: "hello", color: "#123456" });
    const preview = new Y.Doc();
    loadObjects(preview, listObjects(source));
    expect(sorted(preview)).toEqual(sorted(source));
    expect(validObjects([{ id: "x", type: "rect", w: -1 }])).toEqual([]);
  });
});
