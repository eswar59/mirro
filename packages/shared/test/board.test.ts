import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  InvalidObjectError,
  compareLayers,
  createObject,
  deleteObject,
  deleteObjects,
  getObject,
  listObjects,
  objectsOf,
  updateObject,
} from "../src";

const sticky = { type: "sticky", x: 10, y: 20, w: 100, h: 80, z: 1, text: "Hello" } as const;

function sync(a: Y.Doc, b: Y.Doc) {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, fromA);
  Y.applyUpdate(a, fromB);
}

/** Two people who both have the same sticky note open. */
function pair() {
  const a = new Y.Doc();
  const b = new Y.Doc();
  const id = createObject(a, sticky);
  sync(a, b);
  return { a, b, id };
}

describe("objects", () => {
  it("lists a created object in the API shape", () => {
    const doc = new Y.Doc();
    const id = createObject(doc, sticky);
    expect(listObjects(doc)).toEqual([{ id, ...sticky }]);
  });

  it.each([
    ["unknown type", { ...sticky, type: "blob" }],
    ["NaN position", { ...sticky, x: NaN }],
    ["negative size", { ...sticky, w: -1 }],
    ["bad colour", { ...sticky, color: "red" }],
  ])("rejects %s and leaves the board untouched", (_name, input) => {
    const doc = new Y.Doc();
    expect(() => createObject(doc, input as never)).toThrow();
    expect(listObjects(doc)).toEqual([]);
  });

  it("allows negative sizes for connectors only", () => {
    const doc = new Y.Doc();
    const line = createObject(doc, { ...sticky, type: "connector", w: -50 });
    const note = createObject(doc, sticky);
    expect(updateObject(doc, line, { h: -5 })).toBe(true);
    expect(() => updateObject(doc, note, { h: -5 })).toThrow(InvalidObjectError);
  });

  it("does not let a patch change the id or type", () => {
    const doc = new Y.Doc();
    const id = createObject(doc, sticky);
    updateObject(doc, id, { x: 1, id: "other", type: "rect" } as never);
    expect(getObject(doc, id)).toEqual({ id, ...sticky, x: 1 });
  });

  it("puts new objects in front and frames behind, in the same order everywhere", () => {
    const { a, b, id } = pair();
    const frame = createObject(a, { type: "frame" });
    createObject(a, { type: "rect" });
    createObject(b, { type: "rect" });
    sync(a, b);
    const order = (doc: Y.Doc) => listObjects(doc).sort(compareLayers).map((o) => o.id);
    expect(order(a)).toEqual(order(b));
    expect(order(a).slice(0, 2)).toEqual([frame, id]);
  });

  it("reports missing objects", () => {
    const doc = new Y.Doc();
    expect(updateObject(doc, "nope", { x: 1 })).toBe(false);
    expect(deleteObject(doc, "nope")).toBe(false);
  });

  it("treats an entry that is not an object map as missing", () => {
    const doc = new Y.Doc();
    const id = createObject(doc, { type: "rect" });
    (objectsOf(doc) as Y.Map<unknown>).set("junk", "not a map");
    expect(getObject(doc, "junk")).toBeUndefined();
    expect(updateObject(doc, "junk", { x: 1 })).toBe(false);
    expect(listObjects(doc).map((o) => o.id)).toEqual([id]);
  });
});

describe("merging", () => {
  it("keeps edits to different fields of one object", () => {
    const { a, b, id } = pair();
    updateObject(a, id, { x: 500 });
    updateObject(b, id, { color: "#ff0000" });
    sync(a, b);
    expect(getObject(a, id)).toEqual({ id, ...sticky, x: 500, color: "#ff0000" });
    expect(getObject(b, id)).toEqual(getObject(a, id));
  });

  it("gives a same-field conflict to the higher clientID, not the busier client", () => {
    const { a, b, id } = pair();
    const [low, high] = a.clientID < b.clientID ? [a, b] : [b, a];
    for (let x = 1; x <= 10; x++) updateObject(low, id, { x });
    updateObject(high, id, { x: 999 });
    sync(a, b);
    expect(getObject(a, id)?.x).toBe(999);
    expect(getObject(b, id)?.x).toBe(999);
  });

  it("lets the later edit win once it has seen the earlier one", () => {
    const { a, b, id } = pair();
    const [low, high] = a.clientID < b.clientID ? [a, b] : [b, a];
    updateObject(high, id, { x: 1 });
    sync(a, b);
    updateObject(low, id, { x: 2 });
    sync(a, b);
    expect(getObject(high, id)?.x).toBe(2);
  });

  it("keeps both people's typing in one note", () => {
    const { a, b, id } = pair();
    updateObject(a, id, { text: "Hello from Ana" });
    updateObject(b, id, { text: "Oh, Hello" });
    sync(a, b);
    expect(getObject(a, id)?.text).toBe("Oh, Hello from Ana");
    expect(getObject(b, id)?.text).toBe("Oh, Hello from Ana");
  });

  it("agrees that a deleted object stays deleted despite an edit", () => {
    const { a, b, id } = pair();
    deleteObject(a, id);
    updateObject(b, id, { x: 1, text: "still here?" });
    sync(a, b);
    expect(listObjects(a)).toEqual([]);
    expect(listObjects(b)).toEqual([]);
  });

  it("ignores an update applied twice", () => {
    const { a, id } = pair();
    const copy = new Y.Doc();
    const update = Y.encodeStateAsUpdate(a);
    Y.applyUpdate(copy, update);
    Y.applyUpdate(copy, update);
    expect(listObjects(copy)).toEqual([{ id, ...sticky }]);
  });

  it.each([
    ["abc", "abXc"],
    ["aaa", "aa"],
    ["", "new"],
    ["old", ""],
    ["hi \u{1F600}", "hi \u{1F601}"],
    ["\u{1F600}", "\u{1FA00}"],
  ])("replaces text %j with %j, also for a peer", (before, after) => {
    const { a, b, id } = pair();
    updateObject(a, id, { text: before });
    updateObject(a, id, { text: after });
    sync(a, b);
    expect(getObject(b, id)?.text).toBe(after);
  });
});

describe("deleting several objects", () => {
  it("also deletes the connectors attached to them, and nothing else", () => {
    const doc = new Y.Doc();
    const a = createObject(doc, { type: "rect" });
    const b = createObject(doc, { type: "rect" });
    const ab = createObject(doc, { type: "connector", from: a, to: b });
    const fromB = createObject(doc, { type: "connector", from: b });
    const loose = createObject(doc, { type: "connector" });
    expect(deleteObjects(doc, [a, "missing"])).toBe(2);
    expect(listObjects(doc).map((o) => o.id).sort()).toEqual([b, fromB, loose].sort());
  });

  it("is one change, so it reaches other people together", () => {
    const doc = new Y.Doc();
    const ids = [createObject(doc, { type: "rect" }), createObject(doc, { type: "rect" })];
    let updates = 0;
    doc.on("update", () => updates++);
    deleteObjects(doc, ids);
    expect(updates).toBe(1);
  });
});
