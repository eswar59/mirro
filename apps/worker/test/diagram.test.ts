import type { Diagram } from "@mirro/shared";
import { describe, expect, it } from "vitest";
import { normalizeDiagram, parseDiagram } from "../src/diagram";
import { buildRunObjects, layoutDiagram, placeBeside } from "../src/layout";

const node = (id: string) => ({ id, label: id.toUpperCase(), shape: "rect" as const });

describe("parseDiagram", () => {
  it("reads plain JSON and JSON in a code fence", () => {
    const json = JSON.stringify({ nodes: [node("a")], edges: [] });
    expect(parseDiagram(json)?.nodes).toEqual([node("a")]);
    expect(parseDiagram("```json\n" + json + "\n```")?.nodes).toEqual([node("a")]);
  });

  it("returns null for text that is not a usable diagram", () => {
    for (const text of ["", "Sure! Here is your diagram", "{", '{"nodes": []}', '{"nodes": "a"}']) {
      expect(parseDiagram(text)).toBeNull();
    }
  });
});

describe("normalizeDiagram", () => {
  it("drops edges to missing nodes, self-loops, repeats and duplicate nodes", () => {
    const diagram: Diagram = {
      nodes: [node("a"), node("b"), { ...node("a"), label: "second a" }],
      edges: [
        { from: "a", to: "b" },
        { from: "a", to: "ghost" },
        { from: "b", to: "b" },
        { from: "a", to: "b" },
      ],
    };
    expect(normalizeDiagram(diagram)).toEqual({
      nodes: [node("a"), node("b")],
      edges: [{ from: "a", to: "b" }],
    });
  });

  it("uses the id when a label is empty", () => {
    expect(normalizeDiagram({ nodes: [{ id: "db", label: "", shape: "rect" }], edges: [] })?.nodes[0]?.label).toBe(
      "db",
    );
  });
});

describe("layout", () => {
  const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  it("puts every node below the nodes that point at it", () => {
    const boxes = layoutDiagram({
      nodes: [node("user"), node("api"), node("db"), node("cache")],
      edges: [
        { from: "user", to: "api" },
        { from: "api", to: "db" },
        { from: "api", to: "cache" },
      ],
    });
    expect(boxes.get("user")!.y).toBeLessThan(boxes.get("api")!.y);
    expect(boxes.get("api")!.y).toBeLessThan(boxes.get("db")!.y);
    expect(boxes.get("db")!.y).toBe(boxes.get("cache")!.y);
  });

  it("handles cycles", () => {
    const boxes = layoutDiagram({
      nodes: [node("a"), node("b"), node("c")],
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
        { from: "c", to: "a" },
      ],
    });
    expect(new Set([...boxes.values()].map((b) => b.y)).size).toBe(3);
  });

  it("never overlaps boxes, for many random graphs", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 200; round++) {
      const nodes = Array.from({ length: 1 + Math.floor(random() * 30) }, (_, i) => node(`n${i}`));
      const edges = Array.from({ length: Math.floor(random() * 60) }, () => ({
        from: nodes[Math.floor(random() * nodes.length)]!.id,
        to: nodes[Math.floor(random() * nodes.length)]!.id,
      }));
      const diagram = normalizeDiagram({ nodes, edges })!;
      const boxes = [...layoutDiagram(diagram).values()];
      expect(boxes).toHaveLength(nodes.length);
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i]!, boxes[j]!)).toBe(false);
      }
    }
  });

  it("builds a frame, boxes and attached arrows with ids from the run", () => {
    const { objects, bounds } = buildRunObjects(
      "job1",
      "shop",
      { nodes: [node("a"), { ...node("b"), shape: "ellipse" }], edges: [{ from: "a", to: "b" }] },
      { x: 1000, y: 50 },
    );
    expect(objects.map((o) => [o.id, o.type])).toEqual([
      ["job1-f", "frame"],
      ["job1-n0", "rect"],
      ["job1-n1", "ellipse"],
      ["job1-e0", "connector"],
    ]);
    expect(objects[3]).toMatchObject({ from: "job1-n0", to: "job1-n1" });
    expect(bounds).toMatchObject({ x: 1000, y: 50 });
    for (const box of objects.slice(1, 3)) {
      expect(box.x!).toBeGreaterThanOrEqual(bounds.x);
      expect(box.y! + box.h!).toBeLessThanOrEqual(bounds.y + bounds.h);
    }
  });

  it("places the diagram to the right of what is already there", () => {
    expect(placeBeside([])).toEqual({ x: 0, y: 0 });
    const existing = [
      { id: "a", type: "rect", x: 0, y: 100, w: 300, h: 50, z: 1, text: "" },
      { id: "b", type: "sticky", x: 500, y: -20, w: 100, h: 100, z: 2, text: "" },
      { id: "c", type: "connector", x: 0, y: 0, w: 5000, h: 0, z: 3, text: "" },
    ] as const;
    expect(placeBeside([...existing])).toEqual({ x: 800, y: -20 });
  });
});
