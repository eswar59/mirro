import type { BoardObject } from "@mirro/shared";
import { type BoardEditor, DEFAULTS } from "./editor";
import {
  HANDLES,
  type Line,
  type Lookup,
  type Point,
  type Rect,
  arrowHead,
  boundsOf,
  connectorLine,
  handlePosition,
  rectBetween,
  toScreen,
} from "./geometry";
import { wrapText } from "./text";

export const FONT_SIZE = 16;
export const LINE_HEIGHT = 20;
export const PADDING = 10;
export const FONT_FAMILY = "system-ui, sans-serif";
export const FONT = `${FONT_SIZE}px ${FONT_FAMILY}`;
const ACCENT = "#4263eb";
export const INK = "#212529";
export const FRAME_INK = "#495057";
export const BACKGROUND = "#f8f9fa";
/** Below this zoom, text is too small to read, so it is not drawn. */
const TEXT_MIN_ZOOM = 0.25;
/** Below this zoom, objects are drawn as plain shapes: no outlines, arrow heads or text. */
export const SIMPLE_ZOOM = 0.2;

/** What drawing an object needs to know besides the object. */
export interface Scene {
  lookup: Lookup;
  zoom: number;
  /** The text being edited is shown by the text box instead. */
  editingId: string | null;
}

export interface Cursor extends Point {
  id: number;
  name: string;
  color: string;
}

// Wrapping is slow, and each object keeps its identity until it changes.
const wrapped = new WeakMap<BoardObject, string[]>();

export function render(
  ctx: CanvasRenderingContext2D,
  editor: BoardEditor,
  cursors: readonly Cursor[],
  width: number,
  height: number,
  pixelRatio: number,
): void {
  const { camera } = editor;
  const scale = camera.zoom * pixelRatio;
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, width, height);
  ctx.setTransform(scale, 0, 0, scale, -camera.x * scale, -camera.y * scale);

  // The margin leaves room for frame titles and arrow heads just off screen.
  const margin = 30;
  const view: Rect = {
    x: camera.x - margin,
    y: camera.y - margin,
    w: width / camera.zoom + 2 * margin,
    h: height / camera.zoom + 2 * margin,
  };
  drawObjects(ctx, editor.inArea(view), { lookup: editor.lookup, zoom: camera.zoom, editingId: editor.editingId });
  drawDraft(ctx, editor);
  drawSelection(ctx, editor);

  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  for (const cursor of cursors) drawCursor(ctx, cursor, toScreen(camera, cursor));
}

/** `objects` back to front, on a context already set to board units. */
export function drawObjects(ctx: CanvasRenderingContext2D, objects: readonly BoardObject[], scene: Scene): void {
  ctx.font = FONT;
  ctx.textBaseline = "top";
  if (scene.zoom < SIMPLE_ZOOM) drawSimple(ctx, objects, scene);
  else for (const object of objects) drawObject(ctx, object, scene);
}

function drawObject(ctx: CanvasRenderingContext2D, object: BoardObject, scene: Scene): void {
  const { x, y, w, h, type } = object;
  const color = object.color ?? DEFAULTS[type].color;
  if (type === "connector") {
    drawArrow(ctx, connectorLine(object, scene.lookup), color);
    return;
  }
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = type === "frame" ? "#adb5bd" : "#495057";
  ctx.fillStyle = color;
  if (type === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (type !== "text") {
    ctx.fillRect(x, y, w, h);
    if (type !== "sticky") ctx.strokeRect(x, y, w, h);
  }
  // While a text is being edited, the text box on top shows it.
  if (object.text && scene.editingId !== object.id && scene.zoom >= TEXT_MIN_ZOOM) {
    drawText(ctx, object, color);
  }
}

function drawSimple(ctx: CanvasRenderingContext2D, objects: readonly BoardObject[], scene: Scene): void {
  ctx.lineWidth = 2 / scene.zoom;
  for (const object of objects) {
    const color = object.color ?? DEFAULTS[object.type].color;
    if (object.type === "connector") {
      const { from, to } = connectorLine(object, scene.lookup);
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    } else if (object.type === "frame") {
      ctx.strokeStyle = "#adb5bd";
      ctx.strokeRect(object.x, object.y, object.w, object.h);
    } else if (object.type !== "text") {
      ctx.fillStyle = color;
      ctx.fillRect(object.x, object.y, object.w, object.h);
    }
  }
}

function drawText(ctx: CanvasRenderingContext2D, object: BoardObject, color: string): void {
  const { x, y, w, h, type, text } = object;
  if (type === "frame") {
    ctx.fillStyle = FRAME_INK;
    ctx.fillText(text, x, y - LINE_HEIGHT - 2);
    return;
  }
  let lines = wrapped.get(object);
  if (!lines) {
    lines = wrapText(text, textWidth(object), (s) => ctx.measureText(s).width);
    wrapped.set(object, lines);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = type === "text" ? color : INK;
  const { centered, left, top } = textLayout(object, lines.length);
  ctx.textAlign = centered ? "center" : "left";
  lines.forEach((line, i) => ctx.fillText(line, left, top + i * LINE_HEIGHT));
  ctx.restore();
}

export const textWidth = (object: BoardObject): number => Math.max(1, object.w - 2 * PADDING);

/** Where wrapped text starts. Shapes centre it; notes and text boxes start at the top left. */
export function textLayout({ type, x, y, w, h }: BoardObject, lineCount: number) {
  const centered = type === "rect" || type === "ellipse";
  return {
    centered,
    left: centered ? x + w / 2 : x + PADDING,
    top: centered ? Math.max(y + PADDING, y + (h - lineCount * LINE_HEIGHT) / 2) : y + PADDING,
  };
}

function drawArrow(ctx: CanvasRenderingContext2D, line: Line, color: string): void {
  const { from, to } = line;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  for (const end of arrowHead(line)) {
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(end.x, end.y);
  }
  ctx.stroke();
}

function drawDraft(ctx: CanvasRenderingContext2D, { draft, camera }: BoardEditor): void {
  if (!draft) return;
  if (draft.type === "connector") return drawArrow(ctx, draft, ACCENT);
  const { x, y, w, h } = rectBetween(draft.from, draft.to);
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.5 / camera.zoom;
  ctx.strokeRect(x, y, w, h);
}

function drawSelection(ctx: CanvasRenderingContext2D, editor: BoardEditor): void {
  const { selection, selectionBox, marquee, camera, canEdit } = editor;
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 2 / camera.zoom;
  for (const object of selection) {
    const { x, y, w, h } = boundsOf(object, editor.lookup);
    ctx.strokeRect(x, y, w, h);
  }
  if (selectionBox && selection.length > 1) {
    ctx.save();
    ctx.setLineDash([6 / camera.zoom, 4 / camera.zoom]);
    ctx.lineWidth = 1 / camera.zoom;
    ctx.strokeRect(selectionBox.x, selectionBox.y, selectionBox.w, selectionBox.h);
    ctx.restore();
  }
  if (marquee) {
    ctx.fillStyle = "rgb(66 99 235 / 8%)";
    ctx.fillRect(marquee.x, marquee.y, marquee.w, marquee.h);
    ctx.lineWidth = 1 / camera.zoom;
    ctx.strokeRect(marquee.x, marquee.y, marquee.w, marquee.h);
  }
  if (!canEdit || !selectionBox) return;
  const size = 8 / camera.zoom;
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = 2 / camera.zoom;
  for (const handle of HANDLES) {
    const p = handlePosition(selectionBox, handle);
    ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
    ctx.strokeRect(p.x - size / 2, p.y - size / 2, size, size);
  }
}

function drawCursor(ctx: CanvasRenderingContext2D, cursor: Cursor, { x, y }: Point): void {
  ctx.fillStyle = cursor.color;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + 5, y + 16);
  ctx.lineTo(x + 14, y + 9);
  ctx.closePath();
  ctx.fill();
  ctx.font = "12px system-ui, sans-serif";
  ctx.textAlign = "left";
  const width = ctx.measureText(cursor.name).width;
  ctx.fillRect(x + 12, y + 14, width + 10, 18);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(cursor.name, x + 17, y + 17);
}
