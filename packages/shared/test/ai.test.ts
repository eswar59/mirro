import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  type AiRunInput,
  InvalidObjectError,
  aiRunsOf,
  applyAiRun,
  clusterRequestSchema,
  createObject,
  deleteObject,
  diagramSchema,
  getObject,
  listAiRuns,
  listObjects,
  undoAiRun,
  updateObject,
} from "../src";

const run: AiRunInput = {
  runId: "run1",
  kind: "diagram",
  prompt: "a URL shortener",
  by: "Ana",
  objects: [
    { id: "run1-f", type: "frame", x: 0, y: 0, w: 500, h: 300, text: "a URL shortener" },
    { id: "run1-n0", type: "rect", x: 60, y: 60, w: 180, h: 80, text: "API" },
    { id: "run1-n1", type: "ellipse", x: 300, y: 60, w: 180, h: 80, text: "User" },
    { id: "run1-e0", type: "connector", x: 390, y: 100, w: -240, h: 0, from: "run1-n1", to: "run1-n0" },
  ],
};

function sync(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
}

describe("AI runs", () => {
  it("adds the whole diagram and its record in one update", () => {
    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => updates.push(update));

    expect(applyAiRun(doc, run)).toEqual({
      created: ["run1-f", "run1-n0", "run1-n1", "run1-e0"],
      moved: [],
      alreadyApplied: false,
    });
    expect(updates).toHaveLength(1);
    expect(getObject(doc, "run1-e0")).toMatchObject({ from: "run1-n1", to: "run1-n0" });
    expect(listAiRuns(doc)).toEqual([
      expect.objectContaining({ id: "run1", by: "Ana", undone: false, created: expect.any(Array) }),
    ]);
  });

  it("makes one diagram when the same run is applied twice", () => {
    const doc = new Y.Doc();
    applyAiRun(doc, run);
    const again = applyAiRun(doc, { ...run, objects: [{ id: "run1-x", type: "rect" }] });
    expect(again.alreadyApplied).toBe(true);
    expect(listObjects(doc)).toHaveLength(4);
    expect(getObject(doc, "run1-x")).toBeUndefined();
  });

  it("changes nothing when one object is invalid or an id is taken", () => {
    const doc = new Y.Doc();
    createObject(doc, { type: "sticky" }, undefined, "taken");
    const bad = { ...run, objects: [...run.objects, { id: "run1-bad", type: "rect", w: -5 }] };
    expect(() => applyAiRun(doc, bad)).toThrow();
    const clash = { ...run, objects: [...run.objects, { id: "taken", type: "rect" }] };
    expect(() => applyAiRun(doc, clash)).toThrow(InvalidObjectError);
    expect(listObjects(doc).map((o) => o.id)).toEqual(["taken"]);
    expect(listAiRuns(doc)).toEqual([]);
  });

  it("undo removes only what the AI made, for everyone", () => {
    const [ana, ben] = [new Y.Doc(), new Y.Doc()];
    const mine = createObject(ana, { type: "sticky", text: "keep me" });
    applyAiRun(ana, run);
    sync(ana, ben);
    // Ben edits an AI box and adds his own note before Ana undoes the run.
    updateObject(ben, "run1-n0", { text: "API gateway" });
    const his = createObject(ben, { type: "rect" });
    sync(ana, ben);

    expect(undoAiRun(ana, "run1")).toBe(true);
    sync(ana, ben);
    for (const doc of [ana, ben]) {
      expect(listObjects(doc).map((o) => o.id).sort()).toEqual([mine, his].sort());
      expect(listAiRuns(doc)[0]?.undone).toBe(true);
    }
    expect(undoAiRun(ben, "run1")).toBe(false);
    expect(undoAiRun(ben, "missing")).toBe(false);
  });
});

describe("diagram from the LLM", () => {
  it("fills a missing or unknown shape and trims long labels", () => {
    const parsed = diagramSchema.parse({
      nodes: [{ id: 1, label: ` ${"x".repeat(300)} ` }, { id: "b", label: "B", shape: "hexagon" }],
    });
    expect(parsed.nodes.map((n) => n.shape)).toEqual(["rect", "rect"]);
    expect(parsed.nodes[0]).toMatchObject({ id: "1" });
    expect(parsed.nodes[0]!.label).toHaveLength(120);
    expect(parsed.edges).toEqual([]);
  });

  it("refuses a diagram without nodes", () => {
    expect(diagramSchema.safeParse({ nodes: [], edges: [] }).success).toBe(false);
    expect(diagramSchema.safeParse({ boxes: [] }).success).toBe(false);
  });
});

describe("runs that move notes (clustering)", () => {
  const frame = { id: "c1-f0", type: "frame", x: 1000, y: 0, w: 400, h: 300, text: "Ideas" };

  function board() {
    const doc = new Y.Doc();
    const a = createObject(doc, { type: "sticky", x: 0, y: 0, text: "a" });
    const b = createObject(doc, { type: "sticky", x: 200, y: 0, text: "b" });
    return { doc, a, b };
  }
  const cluster = (moves: { id: string; x: number; y: number }[]): AiRunInput => ({
    runId: "c1",
    kind: "cluster",
    prompt: "Group 2 sticky notes",
    by: "Ana",
    objects: [frame],
    moves,
  });

  it("creates the frames and moves the notes in one update, remembering where they were", () => {
    const { doc, a, b } = board();
    let updates = 0;
    doc.on("update", () => updates++);
    const result = applyAiRun(doc, cluster([{ id: a, x: 1040, y: 40 }, { id: b, x: 1220, y: 40 }]));
    expect(result).toEqual({ created: ["c1-f0"], moved: [a, b], alreadyApplied: false });
    expect(updates).toBe(1);
    expect(getObject(doc, a)).toMatchObject({ x: 1040, y: 40 });
    expect(listAiRuns(doc)[0]?.moved).toEqual([
      { id: a, from: { x: 0, y: 0 }, to: { x: 1040, y: 40 } },
      { id: b, from: { x: 200, y: 0 }, to: { x: 1220, y: 40 } },
    ]);
  });

  it("skips a note that was deleted while the AI was working", () => {
    const { doc, a, b } = board();
    deleteObject(doc, b);
    const result = applyAiRun(doc, cluster([{ id: a, x: 1040, y: 40 }, { id: b, x: 1220, y: 40 }]));
    expect(result.moved).toEqual([a]);
    expect(getObject(doc, b)).toBeUndefined();
    expect(listObjects(doc)).toHaveLength(2);
  });

  it("moves nothing again when the same run is applied twice", () => {
    const { doc, a } = board();
    applyAiRun(doc, cluster([{ id: a, x: 1040, y: 40 }]));
    updateObject(doc, a, { x: 5 });
    expect(applyAiRun(doc, cluster([{ id: a, x: 1040, y: 40 }]))).toMatchObject({ alreadyApplied: true, moved: [a] });
    expect(getObject(doc, a)?.x).toBe(5);
  });

  it("undo puts notes back, except one that someone has moved since", () => {
    const [ana, ben] = [new Y.Doc(), new Y.Doc()];
    const a = createObject(ana, { type: "sticky", x: 0, y: 0 });
    const b = createObject(ana, { type: "sticky", x: 200, y: 0 });
    applyAiRun(ana, cluster([{ id: a, x: 1040, y: 40 }, { id: b, x: 1220, y: 40 }]));
    sync(ana, ben);
    updateObject(ben, b, { x: 1300, y: 90 });
    sync(ana, ben);

    expect(undoAiRun(ana, "c1")).toBe(true);
    sync(ana, ben);
    for (const doc of [ana, ben]) {
      expect(getObject(doc, "c1-f0")).toBeUndefined();
      expect(getObject(doc, a)).toMatchObject({ x: 0, y: 0 });
      expect(getObject(doc, b)).toMatchObject({ x: 1300, y: 90 });
    }
  });

  it("reads runs recorded before moves existed, and ignores malformed moves", () => {
    const doc = new Y.Doc();
    applyAiRun(doc, run);
    const record = aiRunsOf(doc).get("run1")!;
    expect(listAiRuns(doc)[0]?.moved).toEqual([]);
    record.set("moved", [{ id: "x" }, "junk", { id: "y", from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }]);
    expect(listAiRuns(doc)[0]?.moved).toEqual([{ id: "y", from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }]);
  });
});

describe("cluster request", () => {
  it("needs two different note ids, at most 100", () => {
    expect(clusterRequestSchema.safeParse({ note_ids: ["a", "b"] }).success).toBe(true);
    expect(clusterRequestSchema.safeParse({ note_ids: ["a"] }).success).toBe(false);
    expect(clusterRequestSchema.safeParse({ note_ids: ["a", "a"] }).success).toBe(false);
    expect(clusterRequestSchema.safeParse({ note_ids: Array.from({ length: 101 }, (_, i) => `n${i}`) }).success).toBe(false);
    expect(clusterRequestSchema.parse({ note_ids: ["a", "b", "a"] }).note_ids).toEqual(["a", "b"]);
  });
});
