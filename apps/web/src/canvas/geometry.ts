import type { BoardObject } from "@mirro/shared";

export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point {
  w: number;
  h: number;
}
/** x and y are the board position shown at the top left of the screen. */
export interface Camera extends Point {
  zoom: number;
}
export interface Line {
  from: Point;
  to: Point;
}
export type Lookup = (id: string) => BoardObject | undefined;

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;
export const MIN_SIZE = 20;
export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type Handle = (typeof HANDLES)[number];

export const toBoard = (camera: Camera, p: Point): Point => ({
  x: camera.x + p.x / camera.zoom,
  y: camera.y + p.y / camera.zoom,
});

export const toScreen = (camera: Camera, p: Point): Point => ({
  x: (p.x - camera.x) * camera.zoom,
  y: (p.y - camera.y) * camera.zoom,
});

/** Zooms while keeping the board point under `screen` in place. */
export function zoomAt(camera: Camera, screen: Point, factor: number): Camera {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.zoom * factor));
  const fixed = toBoard(camera, screen);
  return { x: fixed.x - screen.x / zoom, y: fixed.y - screen.y / zoom, zoom };
}

/** A rectangle between two corners, whichever way it was dragged. */
export const rectBetween = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});

export const intersects = (a: Rect, b: Rect): boolean =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

const center = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Where a line from the middle of the object towards `target` leaves its outline. */
export function edgePoint(object: BoardObject, target: Point): Point {
  const c = center(object);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  const halfW = object.w / 2;
  const halfH = object.h / 2;
  if ((dx === 0 && dy === 0) || halfW === 0 || halfH === 0) return c;
  const scale =
    object.type === "ellipse"
      ? 1 / Math.hypot(dx / halfW, dy / halfH)
      : 1 / Math.max(Math.abs(dx) / halfW, Math.abs(dy) / halfH);
  return { x: c.x + dx * scale, y: c.y + dy * scale };
}

/** The real ends of a connector. Attached ends follow their object. */
export function connectorLine(connector: BoardObject, lookup: Lookup): Line {
  const source = connector.from ? lookup(connector.from) : undefined;
  const target = connector.to ? lookup(connector.to) : undefined;
  const start = source ? center(source) : { x: connector.x, y: connector.y };
  const end = target
    ? center(target)
    : { x: connector.x + connector.w, y: connector.y + connector.h };
  return {
    from: source ? edgePoint(source, end) : start,
    to: target ? edgePoint(target, start) : end,
  };
}

export function boundsOf(object: BoardObject, lookup: Lookup): Rect {
  if (object.type !== "connector") return object;
  const { from, to } = connectorLine(object, lookup);
  return rectBetween(from, to);
}

export function distanceToLine(p: Point, { from, to }: Line): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSquared = dx * dx + dy * dy;
  const along =
    lengthSquared === 0 ? 0 : ((p.x - from.x) * dx + (p.y - from.y) * dy) / lengthSquared;
  const t = Math.min(1, Math.max(0, along));
  return Math.hypot(p.x - from.x - t * dx, p.y - from.y - t * dy);
}

function contains(object: BoardObject, p: Point, tolerance: number, lookup: Lookup): boolean {
  if (object.type === "connector") {
    return distanceToLine(p, connectorLine(object, lookup)) <= tolerance;
  }
  if (object.type === "ellipse") {
    const c = center(object);
    const rx = object.w / 2;
    const ry = object.h / 2;
    return rx > 0 && ry > 0 && ((p.x - c.x) / rx) ** 2 + ((p.y - c.y) / ry) ** 2 <= 1;
  }
  return (
    p.x >= object.x && p.x <= object.x + object.w && p.y >= object.y && p.y <= object.y + object.h
  );
}

/** `ordered` goes from back to front. Returns the front-most object at the point. */
export function hitTest(
  ordered: readonly BoardObject[],
  p: Point,
  tolerance: number,
  lookup: Lookup,
): BoardObject | undefined {
  return ordered.findLast((object) => contains(object, p, tolerance, lookup));
}

/** Drags one handle. The opposite side stays still, even at the minimum size. */
export function resize(start: Rect, handle: Handle, dx: number, dy: number): Rect {
  let { x, y, w, h } = start;
  if (handle.includes("e")) w = Math.max(MIN_SIZE, w + dx);
  if (handle.includes("s")) h = Math.max(MIN_SIZE, h + dy);
  if (handle.includes("w")) {
    const right = x + w;
    w = Math.max(MIN_SIZE, w - dx);
    x = right - w;
  }
  if (handle.includes("n")) {
    const bottom = y + h;
    h = Math.max(MIN_SIZE, h - dy);
    y = bottom - h;
  }
  return { x, y, w, h };
}

export function handlePosition(r: Rect, handle: Handle): Point {
  const x = handle.includes("w") ? r.x : handle.includes("e") ? r.x + r.w : r.x + r.w / 2;
  const y = handle.includes("n") ? r.y : handle.includes("s") ? r.y + r.h : r.y + r.h / 2;
  return { x, y };
}

export function handleAt(r: Rect, p: Point, tolerance: number): Handle | undefined {
  return HANDLES.find((handle) => {
    const at = handlePosition(r, handle);
    return Math.abs(at.x - p.x) <= tolerance && Math.abs(at.y - p.y) <= tolerance;
  });
}
