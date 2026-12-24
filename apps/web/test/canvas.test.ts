import { type BoardObject, createObject, deleteObject, listObjects, updateObject } from "@mirro/shared";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BoardEditor } from "../src/canvas/editor";
import {
  HANDLES,
  MAX_ZOOM,
  MIN_SIZE,
  MIN_ZOOM,
  connectorLine,
  hitTest,
  resize,
  toBoard,
  toScreen,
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

  it("pans when an empty spot is dragged, without editing anything", () => {
    addRect();
    drag([500, 500], [400, 450]);
    expect(editor.camera).toMatchObject({ x: 100, y: 50 });
    expect(only()).toMatchObject({ x: 0, y: 0 });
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
