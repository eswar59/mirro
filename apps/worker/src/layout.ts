import type { BoardObject, CreateObjectInput, Diagram } from "@mirro/shared";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type RunObject = CreateObjectInput & { id: string };

export const NODE_SIZE = { w: 180, h: 80 };
const GAP_X = 60;
const GAP_Y = 100;
const MAX_PER_ROW = 6;
const FRAME_PADDING = 60;
const BESIDE_GAP = 200;
const FRAME_TITLE_LENGTH = 80;

/**
 * A layered layout, top to bottom. Every node sits in a row below all the nodes
 * that point at it. Rows never share a y and boxes in a row never share an x,
 * so boxes cannot overlap. Positions start at (0, 0).
 */
export function layoutDiagram({ nodes, edges }: Diagram): Map<string, Box> {
  const ids = nodes.map((n) => n.id);
  const outgoing = new Map(ids.map((id) => [id, [] as string[]]));
  for (const { from, to } of edges) outgoing.get(from)?.push(to);

  // A cycle (A -> B -> A) has no "below". Depth-first search drops the edges
  // that lead back into the current path, which leaves a graph without cycles.
  const state = new Map<string, "visiting" | "done">();
  const forward = new Map(ids.map((id) => [id, [] as string[]]));
  const finished: string[] = [];
  const visit = (id: string) => {
    state.set(id, "visiting");
    for (const to of outgoing.get(id) ?? []) {
      if (state.get(to) === "visiting") continue;
      forward.get(id)!.push(to);
      if (!state.has(to)) visit(to);
    }
    state.set(id, "done");
    finished.push(id);
  };
  for (const id of ids) if (!state.has(id)) visit(id);

  const layer = new Map(ids.map((id) => [id, 0]));
  const parents = new Map(ids.map((id) => [id, [] as string[]]));
  for (const id of finished.reverse()) {
    for (const to of forward.get(id)!) {
      layer.set(to, Math.max(layer.get(to)!, layer.get(id)! + 1));
      parents.get(to)!.push(id);
    }
  }

  const layers: string[][] = [];
  for (const id of ids) (layers[layer.get(id)!] ??= []).push(id);
  const widest = Math.min(MAX_PER_ROW, Math.max(...layers.map((l) => l?.length ?? 0)));
  const fullWidth = widest * NODE_SIZE.w + (widest - 1) * GAP_X;

  const boxes = new Map<string, Box>();
  const order = new Map(ids.map((id, index) => [id, index]));
  const parentCentre = (id: string) => {
    const placed = parents.get(id)!.map((p) => boxes.get(p)).filter((b) => b !== undefined);
    return placed.length ? placed.reduce((sum, b) => sum + b.x, 0) / placed.length : Infinity;
  };
  let y = 0;
  for (const row of layers) {
    if (!row) continue;
    // Under their parents, roughly, which keeps arrows short and crossings few.
    const sorted = [...row].sort(
      (a, b) => parentCentre(a) - parentCentre(b) || order.get(a)! - order.get(b)!,
    );
    for (let start = 0; start < sorted.length; start += MAX_PER_ROW) {
      const chunk = sorted.slice(start, start + MAX_PER_ROW);
      const width = chunk.length * NODE_SIZE.w + (chunk.length - 1) * GAP_X;
      const left = (fullWidth - width) / 2;
      chunk.forEach((id, i) => {
        boxes.set(id, { x: left + i * (NODE_SIZE.w + GAP_X), y, ...NODE_SIZE });
      });
      y += NODE_SIZE.h + GAP_Y;
    }
  }
  return boxes;
}

/** To the right of everything already on the board, so the diagram covers nothing. */
export function placeBeside(existing: BoardObject[]): { x: number; y: number } {
  const shapes = existing.filter((o) => o.type !== "connector");
  if (shapes.length === 0) return { x: 0, y: 0 };
  return {
    x: Math.round(Math.max(...shapes.map((o) => o.x + o.w)) + BESIDE_GAP),
    y: Math.round(Math.min(...shapes.map((o) => o.y))),
  };
}

/**
 * The board objects for one run: a frame titled with the prompt, a box per
 * node and an arrow per edge. Ids come from the run id, so they are the same
 * every time this run is built.
 */
export function buildRunObjects(
  runId: string,
  prompt: string,
  diagram: Diagram,
  at: { x: number; y: number },
): { objects: RunObject[]; bounds: Box } {
  const boxes = layoutDiagram(diagram);
  const all = [...boxes.values()];
  const width = Math.max(...all.map((b) => b.x + b.w));
  const height = Math.max(...all.map((b) => b.y + b.h));
  const bounds = { x: at.x, y: at.y, w: width + 2 * FRAME_PADDING, h: height + 2 * FRAME_PADDING };

  const objectId = new Map(diagram.nodes.map((node, i) => [node.id, `${runId}-n${i}`]));
  const position = (id: string) => {
    const box = boxes.get(id)!;
    return { x: Math.round(at.x + FRAME_PADDING + box.x), y: Math.round(at.y + FRAME_PADDING + box.y) };
  };
  const centre = (id: string) => {
    const { x, y } = position(id);
    return { x: x + NODE_SIZE.w / 2, y: y + NODE_SIZE.h / 2 };
  };

  const objects: RunObject[] = [
    { id: `${runId}-f`, type: "frame", ...bounds, text: prompt.slice(0, FRAME_TITLE_LENGTH) },
    ...diagram.nodes.map((node) => ({
      id: objectId.get(node.id)!,
      type: node.shape,
      ...position(node.id),
      ...NODE_SIZE,
      text: node.label,
    })),
    ...diagram.edges.map(({ from, to }, i) => {
      const a = centre(from);
      const b = centre(to);
      return {
        id: `${runId}-e${i}`,
        type: "connector" as const,
        x: a.x,
        y: a.y,
        w: b.x - a.x,
        h: b.y - a.y,
        from: objectId.get(from)!,
        to: objectId.get(to)!,
      };
    }),
  ];
  return { objects, bounds };
}
