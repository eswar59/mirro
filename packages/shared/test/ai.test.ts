import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  type AiRunInput,
  InvalidObjectError,
  applyAiRun,
  createObject,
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
