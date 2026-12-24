import { type BoardObject, createObject, deleteObject, listObjects, updateObject } from "@mirro/shared";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { parseClip, pasteInputs, toClip } from "../src/canvas/clipboard";
import { BoardEditor } from "../src/canvas/editor";
import {
  HANDLES,
  MAX_ZOOM,
  MIN_SIZE,
  MIN_ZOOM,
  connectorLine,
  contentsOf,
  hitTest,
  resize,
  scaleRect,
  toBoard,
  toScreen,
  unionOf,
  zoomAt,
} from "../src/canvas/geometry";
import { wrapText } from "../src/canvas/text";

const make = (o: Partial<BoardObject>): BoardObject => ({
  id: "a", type: "rect", x: 0, y: 0, w: 100, h: 100, z: 1, text: "", ...o,
});
const none = () => undefined;

describe("camera", () => {
  it.each([MIN_ZOOM, 0.33, 1, 2.5, MAX_ZOOM])("converts there and back at zoom %d", (zoom) => {
    const camera = { x: -120, y: 45, zoom };
    const back = toScreen(camera, toBoard(camera, { x: 640, y: 360 }));
    expect(back.x).toBeCloseTo(640, 6);
    expect(back.y).toBeCloseTo(360, 6);
  });

  it("keeps the point under the cursor still while zooming, and stops at the limits", () => {
    const cursor = { x: 300, y: 200 };
    const before = { x: 10, y: 20, zoom: 1 };
    for (const factor of [1.3, 0.4, 1000, 0.00001]) {
      const after = zoomAt(before, cursor, factor);
      expect(toBoard(after, cursor).x).toBeCloseTo(toBoard(before, cursor).x, 6);
      expect(toBoard(after, cursor).y).toBeCloseTo(toBoard(before, cursor).y, 6);
      expect(after.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
      expect(after.zoom).toBeLessThanOrEqual(MAX_ZOOM);
    }
  });
});

describe("hit test", () => {
  it("grabs a frame by its title or border, not its inside", () => {
    const frame = make({ type: "frame", w: 400, h: 300 });
    expect(hitTest([frame], { x: 200, y: -10 }, 5, none)).toBeDefined();
    expect(hitTest([frame], { x: 2, y: 150 }, 5, none)).toBeDefined();
    expect(hitTest([frame], { x: 200, y: 150 }, 5, none)).toBeUndefined();
  });

  it("picks the front-most object", () => {
    const [back, front] = [make({ id: "back" }), make({ id: "front", x: 50 })];
    expect(hitTest([back, front], { x: 75, y: 50 }, 5, none)?.id).toBe("front");
    expect(hitTest([back, front], { x: 25, y: 50 }, 5, none)?.id).toBe("back");
    expect(hitTest([back, front], { x: 500, y: 50 }, 5, none)).toBeUndefined();
  });

  it("uses the real outline of ellipses and lines", () => {
    const ellipse = make({ type: "ellipse" });
    expect(hitTest([ellipse], { x: 2, y: 2 }, 5, none)).toBeUndefined();
    expect(hitTest([ellipse], { x: 50, y: 2 }, 5, none)).toBeDefined();
    const line = make({ type: "connector", w: 100, h: -100 });
    expect(hitTest([line], { x: 50, y: -48 }, 5, none)).toBeDefined();
    expect(hitTest([line], { x: 90, y: -10 }, 5, none)).toBeUndefined();
    expect(hitTest([line], { x: 120, y: -120 }, 5, none)).toBeUndefined();
  });
});

describe("resize", () => {
  const start = { x: 100, y: 100, w: 200, h: 100 };

  it.each(HANDLES)("handle %s keeps the opposite side in place, even when over-dragged", (handle) => {
    for (const [dx, dy] of [[30, 20], [-30, -20], [9999, 9999], [-9999, -9999]] as const) {
      const r = resize(start, handle, dx, dy);
      expect(r.w).toBeGreaterThanOrEqual(MIN_SIZE);
      expect(r.h).toBeGreaterThanOrEqual(MIN_SIZE);
      if (!handle.includes("w")) expect(r.x).toBe(100);
      if (!handle.includes("e")) expect(r.x + r.w).toBe(300);
      if (!handle.includes("n")) expect(r.y).toBe(100);
      if (!handle.includes("s")) expect(r.y + r.h).toBe(200);
    }
  });

  it("follows the mouse", () => {
    expect(resize(start, "nw", 10, 20)).toEqual({ x: 110, y: 120, w: 190, h: 80 });
    expect(resize(start, "e", 10, 20)).toEqual({ x: 100, y: 100, w: 210, h: 100 });
  });
});

describe("connectors", () => {
  it("ends at the outline of attached objects and follows them", () => {
    const objects = new Map([
      ["l", make({ id: "l" })],
      ["r", make({ id: "r", x: 300, type: "ellipse" })],
    ]);
    const connector = make({ type: "connector", from: "l", to: "r" });
    const line = () => connectorLine(connector, (id) => objects.get(id));
    expect(line()).toEqual({ from: { x: 100, y: 50 }, to: { x: 300, y: 50 } });
    objects.set("r", make({ id: "r", x: 0, y: 300, type: "ellipse" }));
    expect(line()).toEqual({ from: { x: 50, y: 100 }, to: { x: 50, y: 300 } });
  });

  it("falls back to its own position when an attached object is gone", () => {
    const connector = make({ type: "connector", x: 5, y: 6, w: 10, h: 20, from: "gone", to: "gone" });
    expect(connectorLine(connector, none)).toEqual({ from: { x: 5, y: 6 }, to: { x: 15, y: 26 } });
  });
});

describe("text wrapping", () => {
  const wrap = (text: string, width: number) => wrapText(text, width, (s) => [...s].length);
  it.each([
    ["the quick fox", 9, ["the quick", "fox"]],
    ["a\n\nb", 9, ["a", "", "b"]],
    ["abcdefgh", 3, ["abc", "def", "gh"]],
    ["", 5, [""]],
    ["ab", 0, ["a", "b"]],
  ])("wraps %j at %d", (text, width, lines) => {
    expect(wrap(text, width)).toEqual(lines);
  });
});

describe("editor", () => {
  let doc: Y.Doc;
  let editor: BoardEditor;
  const objects = () => listObjects(doc);
  const only = () => objects()[0]!;

  beforeEach(() => {
    doc = new Y.Doc();
    editor = new BoardEditor(doc);
    editor.setCanEdit(true);
  });
  function drag(...points: [number, number][]) {
    const [first, ...rest] = points.map(([x, y]) => ({ x, y }));
    editor.pointerDown(first!);
    for (const p of rest) editor.pointerMove(p);
    editor.pointerUp();
  }
  const addRect = () => createObject(doc, { type: "rect", x: 0, y: 0, w: 100, h: 100 });

  it.each(["sticky", "rect", "ellipse", "text", "frame"] as const)("draws a %s in any direction", (type) => {
    editor.setTool(type);
    drag([300, 200], [100, 50]);
    expect(only()).toMatchObject({ type, x: 100, y: 50, w: 200, h: 150 });
    expect(editor.selectedId).toBe(only().id);
    expect(editor.tool).toBe("select");
  });

  it("makes a default-size object on a single click", () => {
    editor.setTool("sticky");
    drag([500, 500]);
    expect(only()).toMatchObject({ x: 420, y: 420, w: 160, h: 160 });
    expect(editor.editingId).toBe(only().id);
  });

  it("attaches a connector drawn between two shapes", () => {
    const a = addRect();
    const b = createObject(doc, { type: "rect", x: 300, y: 0, w: 100, h: 100 });
    editor.setTool("connector");
    drag([50, 50], [350, 50]);
    expect(objects().find((o) => o.type === "connector")).toMatchObject({ from: a, to: b });
  });

  it("moves by the right distance when zoomed in", () => {
    addRect();
    editor.camera = { x: 0, y: 0, zoom: 2 };
    drag([100, 100], [140, 100], [160, 120]);
    expect(only()).toMatchObject({ x: 30, y: 10 });
  });

  it("resizes from a handle of the selected object", () => {
    addRect();
    drag([50, 50]);
    drag([100, 100], [150, 170]);
    expect(only()).toMatchObject({ x: 0, y: 0, w: 150, h: 170 });
  });

  it("selects with a box when an empty spot is dragged, and pans with the hand tool", () => {
    addRect();
    drag([500, 500], [-10, -10]);
    expect(editor.selectedIds.size).toBe(1);
    expect(only()).toMatchObject({ x: 0, y: 0 });
    expect(editor.camera).toMatchObject({ x: 0, y: 0 });
    editor.setTool("hand");
    drag([500, 500], [400, 450]);
    expect(editor.camera).toMatchObject({ x: 100, y: 50 });
  });

  it("undoes a whole drag in one step, then redoes it", () => {
    addRect();
    drag([50, 50], [60, 50], [70, 50], [80, 50]);
    drag([80, 50], [180, 50]);
    expect(only().x).toBe(130);
    editor.undo();
    expect(only().x).toBe(30);
    editor.undo();
    expect(only().x).toBe(0);
    editor.redo();
    expect(only().x).toBe(30);
  });

  it("undoes typing before it undoes the new note itself", () => {
    editor.setTool("sticky");
    drag([500, 500]);
    editor.setText(only().id, "H");
    editor.setText(only().id, "Hi");
    editor.undo();
    expect(only().text).toBe("");
    editor.undo();
    expect(objects()).toEqual([]);
  });

  it("undoes my edit and leaves other people's alone", () => {
    const id = addRect();
    drag([50, 50], [150, 50]);
    updateObject(doc, id, { color: "#ff0000" }, "someone else");
    const theirs = createObject(doc, { type: "sticky" }, "someone else");
    editor.undo();
    editor.undo(); // nothing of mine is left
    expect(objects().find((o) => o.id === id)).toMatchObject({ x: 0, color: "#ff0000" });
    expect(objects().some((o) => o.id === theirs)).toBe(true);
  });

  it("brings back a deleted object with its text", () => {
    const id = createObject(doc, { type: "sticky", x: 0, y: 0, text: "keep me" });
    drag([50, 50]);
    editor.deleteSelected();
    expect(objects()).toEqual([]);
    expect(editor.selectedId).toBeNull();
    editor.undo();
    expect(only()).toMatchObject({ id, text: "keep me" });
  });

  it("survives someone deleting the object I am dragging", () => {
    const id = addRect();
    editor.pointerDown({ x: 50, y: 50 });
    deleteObject(doc, id, "someone else");
    editor.pointerMove({ x: 90, y: 50 });
    editor.pointerUp();
    expect(objects()).toEqual([]);
  });

  it("changes nothing for people who may only look", () => {
    const id = addRect();
    const before = JSON.stringify(objects());
    editor.setCanEdit(false);
    editor.setTool("sticky");
    expect(editor.tool).toBe("select");
    drag([50, 50], [90, 90]);
    editor.deleteSelected();
    editor.startEditing(id);
    editor.setText(id, "x");
    editor.undo();
    expect(JSON.stringify(objects())).toBe(before);
    expect(editor.editingId).toBeNull();
  });
});

describe("groups", () => {
  it("measures the box around several objects", () => {
    expect(unionOf([])).toBeNull();
    expect(unionOf([make({ x: 0, y: 0, w: 10, h: 10 }), make({ x: 50, y: -5, w: 10, h: 10 })])).toEqual({
      x: 0, y: -5, w: 60, h: 15,
    });
  });

  it("scales a member with its group", () => {
    const from = { x: 0, y: 0, w: 300, h: 100 };
    const to = { x: 0, y: 0, w: 600, h: 200 };
    expect(scaleRect({ x: 200, y: 0, w: 100, h: 100 }, from, to)).toEqual({ x: 400, y: 0, w: 200, h: 200 });
  });

  it("finds what lies completely inside a frame, nested frames included", () => {
    const frame = make({ id: "f", type: "frame", w: 500, h: 500 });
    const inner = make({ id: "inner", type: "frame", x: 10, y: 10, w: 200, h: 200 });
    const deep = make({ id: "deep", x: 20, y: 20, w: 10, h: 10 });
    const across = make({ id: "across", x: 450, y: 0, w: 100, h: 10 });
    const ids = contentsOf(frame, [frame, inner, deep, across], none).map((o) => o.id);
    expect(ids).toEqual(["inner", "deep"]);
  });
});

describe("clipboard", () => {
  let n = 0;
  const newId = () => `new${++n}`;

  it("refuses text that is not ours, or not valid", () => {
    expect(parseClip("hello")).toBeNull();
    expect(parseClip(JSON.stringify({ kind: "other", objects: [] }))).toBeNull();
    const bad = { kind: "mirro/objects@1", objects: [{ id: "a", type: "rect", w: -5 }] };
    expect(parseClip(JSON.stringify(bad))).toBeNull();
    const tooMany = { kind: "mirro/objects@1", objects: Array.from({ length: 501 }, (_, i) => ({ id: `${i}`, type: "rect" })) };
    expect(parseClip(JSON.stringify(tooMany))).toBeNull();
  });

  it("makes new ids, moves the copies, and re-links connectors among them", () => {
    const a = make({ id: "a" });
    const b = make({ id: "b", x: 300 });
    const ab = make({ id: "ab", type: "connector", from: "a", to: "b" });
    const objects = new Map([a, b, ab].map((o) => [o.id, o]));
    const clip = parseClip(toClip([a, b, ab], (id) => objects.get(id)))!;
    const pasted = pasteInputs(clip, { x: 20, y: 20 }, newId);
    const ids = pasted.map((p) => p.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids.some((id) => objects.has(id))).toBe(false);
    const copyOf = (old: string) => pasted[clip.findIndex((o) => o.id === old)]!;
    expect(copyOf("a").input).toMatchObject({ x: 20, y: 20 });
    expect(copyOf("ab").input).toMatchObject({ from: copyOf("a").id, to: copyOf("b").id });
  });

  it("lets go of an object that was not copied, keeping the end where it was", () => {
    const a = make({ id: "a" });
    const b = make({ id: "b", x: 300 });
    const ab = make({ id: "ab", type: "connector", from: "a", to: "b" });
    const objects = new Map([a, b, ab].map((o) => [o.id, o]));
    const clip = parseClip(toClip([a, ab], (id) => objects.get(id)))!;
    const line = pasteInputs(clip, { x: 0, y: 0 }, newId).find((p) => p.input.type === "connector")!.input;
    expect(line.to).toBeUndefined();
    expect(line.from).toBeDefined();
    // It ended on the left edge of b, at (300, 50).
    expect({ x: line.x! + line.w!, y: line.y! + line.h! }).toEqual({ x: 300, y: 50 });
  });
});

describe("editing several objects", () => {
  let doc: Y.Doc;
  let editor: BoardEditor;
  const objects = () => listObjects(doc);
  const get = (id: string) => objects().find((o) => o.id === id);

  beforeEach(() => {
    doc = new Y.Doc();
    editor = new BoardEditor(doc);
    editor.setCanEdit(true);
  });
  function drag(...points: [number, number][]) {
    const [first, ...rest] = points.map(([x, y]) => ({ x, y }));
    editor.pointerDown(first!);
    for (const p of rest) editor.pointerMove(p);
    editor.pointerUp();
  }
  const rect = (x: number, y = 0, w = 100, h = 100) => createObject(doc, { type: "rect", x, y, w, h });

  it("selects with a box, and Shift adds or removes one object", () => {
    const [a, b, far] = [rect(0), rect(200), rect(1000)];
    drag([-20, -20], [320, 120]);
    expect([...editor.selectedIds].sort()).toEqual([a, b].sort());
    editor.pointerDown({ x: 1050, y: 50 }, { add: true });
    editor.pointerUp();
    expect(editor.selectedIds.has(far)).toBe(true);
    editor.pointerDown({ x: 50, y: 50 }, { add: true });
    editor.pointerUp();
    expect([...editor.selectedIds].sort()).toEqual([b, far].sort());
  });

  it("moves the whole selection together, undone in one step", () => {
    const [a, b] = [rect(0), rect(200)];
    editor.select([a, b]);
    drag([50, 50], [80, 60], [100, 80]);
    expect(get(a)).toMatchObject({ x: 50, y: 30 });
    expect(get(b)).toMatchObject({ x: 250, y: 30 });
    editor.undo();
    expect(get(a)).toMatchObject({ x: 0, y: 0 });
    expect(get(b)).toMatchObject({ x: 200, y: 0 });
  });

  it("resizes a group from a corner of its box: every member scales", () => {
    const [a, b] = [rect(0), rect(200)];
    editor.select([a, b]);
    drag([300, 100], [600, 200]);
    expect(get(a)).toMatchObject({ x: 0, y: 0, w: 200, h: 200 });
    expect(get(b)).toMatchObject({ x: 400, y: 0, w: 200, h: 200 });
  });

  it("moves a frame with what is inside it, each object once", () => {
    const frame = createObject(doc, { type: "frame", x: 0, y: 0, w: 400, h: 300 });
    const child = rect(50, 50);
    const outside = rect(500);
    drag([200, -10], [300, -10]);
    expect(get(frame)).toMatchObject({ x: 100 });
    expect(get(child)).toMatchObject({ x: 150 });
    expect(get(outside)).toMatchObject({ x: 500 });
    // The child is selected too: it still moves 100, not 200.
    editor.select([frame, child]);
    drag([300, -10], [400, -10]);
    expect(get(frame)).toMatchObject({ x: 200 });
    expect(get(child)).toMatchObject({ x: 250 });
  });

  it("starts a box select when dragging inside a frame", () => {
    const frame = createObject(doc, { type: "frame", x: 0, y: 0, w: 400, h: 300 });
    const child = rect(50, 50);
    drag([20, 20], [200, 200]);
    expect(get(frame)).toMatchObject({ x: 0, y: 0 });
    expect([...editor.selectedIds]).toEqual([child]);
  });

  it("pastes copies with new ids, re-linked connectors, a step further each time", () => {
    const [a, b] = [rect(0), rect(300)];
    const ab = createObject(doc, { type: "connector", from: a, to: b });
    editor.select([a, b]);
    expect(editor.copy()).toBeTruthy();
    editor.paste();
    const first = objects().filter((o) => ![a, b, ab].includes(o.id));
    expect(first).toHaveLength(3);
    const copyA = first.find((o) => o.type === "rect" && o.x === 20)!;
    const copyB = first.find((o) => o.type === "rect" && o.x === 320)!;
    expect(first.find((o) => o.type === "connector")).toMatchObject({ from: copyA.id, to: copyB.id });
    expect([...editor.selectedIds].sort()).toEqual(first.map((o) => o.id).sort());
    editor.paste();
    expect(objects().filter((o) => o.type === "rect" && o.x === 40)).toHaveLength(1);
    editor.undo();
    editor.undo();
    expect(objects()).toHaveLength(3);
  });

  it("copies a frame with its contents, and pastes other text as a sticky note", () => {
    createObject(doc, { type: "frame", x: 0, y: 0, w: 400, h: 300 });
    rect(50, 50);
    drag([200, -10]);
    editor.paste(editor.copy());
    expect(objects()).toHaveLength(4);
    editor.paste("Buy milk", { x: 400, y: 300 });
    expect(objects().find((o) => o.type === "sticky")).toMatchObject({ text: "Buy milk", x: 320, y: 220 });
  });

  it("deletes a shape together with its connectors", () => {
    const [a, b, c] = [rect(0), rect(300), rect(600)];
    createObject(doc, { type: "connector", from: a, to: b });
    const bc = createObject(doc, { type: "connector", from: b, to: c });
    editor.select([a]);
    editor.deleteSelected();
    expect(objects().map((o) => o.id).sort()).toEqual([b, c, bc].sort());
    editor.undo();
    expect(objects()).toHaveLength(5);
  });

  it("colours the selection and changes its layer, keeping the order inside it", () => {
    const [a, b, c] = [rect(0), rect(10), rect(20)];
    editor.select([a, b]);
    editor.setColor("#ffa8a8");
    expect([get(a)?.color, get(b)?.color, get(c)?.color]).toEqual(["#ffa8a8", "#ffa8a8", undefined]);
    editor.bringToFront();
    expect(editor.ordered.map((o) => o.id)).toEqual([c, a, b]);
    editor.select([b, c]);
    editor.sendToBack();
    expect(editor.ordered.map((o) => o.id)).toEqual([c, b, a]);
  });

  it("nudges with the arrow keys, duplicates, and selects everything", () => {
    const a = rect(0);
    editor.select([a]);
    editor.nudge(10, -1);
    expect(get(a)).toMatchObject({ x: 10, y: -1 });
    editor.duplicate();
    expect(objects()).toHaveLength(2);
    editor.selectAll();
    expect(editor.selectedIds.size).toBe(2);
  });

  it("changes nothing for people who may only look", () => {
    const a = rect(0);
    editor.setCanEdit(false);
    editor.select([a]);
    const before = JSON.stringify(objects());
    editor.nudge(5, 5);
    editor.setColor("#ffa8a8");
    editor.bringToFront();
    editor.duplicate();
    editor.paste(editor.copy());
    editor.cut();
    expect(JSON.stringify(objects())).toBe(before);
  });
});
