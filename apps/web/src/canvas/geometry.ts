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
/** Frames are grabbed by their title strip (above the frame) or their border, so a drag inside starts a box select. */
export const FRAME_TITLE = 24;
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

/** True when `inner` lies completely inside `outer`. */
export const inside = (inner: Rect, outer: Rect): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h;

/** The smallest rectangle around all of them, or null for none. */
export function unionOf(rects: Iterable<Rect>): Rect | null {
  let box: { left: number; top: number; right: number; bottom: number } | null = null;
  for (const r of rects) {
    box = box
      ? {
          left: Math.min(box.left, r.x),
          top: Math.min(box.top, r.y),
          right: Math.max(box.right, r.x + r.w),
          bottom: Math.max(box.bottom, r.y + r.h),
        }
      : { left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h };
  }
  return box && { x: box.left, y: box.top, w: box.right - box.left, h: box.bottom - box.top };
}

/** Where `r` ends up when the box `from` is stretched to `to`. Used to resize a group. */
export function scaleRect(r: Rect, from: Rect, to: Rect): Rect {
  const sx = from.w === 0 ? 1 : to.w / from.w;
  const sy = from.h === 0 ? 1 : to.h / from.h;
  return {
    x: Math.round(to.x + (r.x - from.x) * sx),
    y: Math.round(to.y + (r.y - from.y) * sy),
    w: Math.round(r.w * sx),
    h: Math.round(r.h * sy),
  };
}

/** Everything lying completely inside the frame, frames inside it and their contents included. */
export function contentsOf(frame: BoardObject, objects: readonly BoardObject[], lookup: Lookup): BoardObject[] {
  return objects.filter((o) => o.id !== frame.id && inside(boundsOf(o, lookup), frame));
}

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

/** The two short strokes of an arrow head at the `to` end. */
export function arrowHead({ from, to }: Line, size = 12): [Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const end = (side: number): Point => ({
    x: to.x - size * Math.cos(angle + side),
    y: to.y - size * Math.sin(angle + side),
  });
  return [end(-0.45), end(0.45)];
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
  if (object.type === "frame") {
    const { x, y, w, h } = object;
    const title = p.x >= x && p.x <= x + w && p.y >= y - FRAME_TITLE && p.y <= y;
    const outer = p.x >= x - tolerance && p.x <= x + w + tolerance && p.y >= y - tolerance && p.y <= y + h + tolerance;
    const inner = p.x > x + tolerance && p.x < x + w - tolerance && p.y > y + tolerance && p.y < y + h - tolerance;
    return title || (outer && !inner);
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
