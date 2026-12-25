import { describe, expect, it } from "vitest";
import { plan } from "../seed";

describe("seed plan", () => {
  it.each([2000, 500, 37])("makes exactly %d objects, every connector between two different shapes", (count) => {
    const { shapes, links } = plan(count);
    expect(shapes.length + links.length).toBe(count);
    const notes = shapes.filter((s) => s.type !== "frame").length;
    for (const [a, b] of links) {
      expect(a).not.toBe(b);
      expect(Math.max(a, b)).toBeLessThan(notes);
    }
  });
});
