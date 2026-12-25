import type { BoardObject } from "@mirro/shared";
import { type BoardEditor, DEFAULTS } from "./editor";
import {
  HANDLES,
  type Line,
  type Point,
  type Rect,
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
const FONT = `${FONT_SIZE}px system-ui, sans-serif`;
const ACCENT = "#4263eb";
const INK = "#212529";
/** Below this zoom, text is too small to read, so it is not drawn. */
const TEXT_MIN_ZOOM = 0.25;
/** Below this zoom, objects are drawn as plain shapes: no outlines, arrow heads or text. */
export const SIMPLE_ZOOM = 0.2;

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
  ctx.fillStyle = "#f8f9fa";
  ctx.fillRect(0, 0, width, height);
  ctx.setTransform(scale, 0, 0, scale, -camera.x * scale, -camera.y * scale);
  ctx.font = FONT;
  ctx.textBaseline = "top";

  // The margin leaves room for frame titles and arrow heads just off screen.
  const margin = 30;
  const view: Rect = {
    x: camera.x - margin,
    y: camera.y - margin,
    w: width / camera.zoom + 2 * margin,
    h: height / camera.zoom + 2 * margin,
  };
  const visible = editor.inArea(view);
  if (camera.zoom < SIMPLE_ZOOM) drawSimple(ctx, visible, editor);
  else for (const object of visible) drawObject(ctx, object, editor);
  drawDraft(ctx, editor);
  drawSelection(ctx, editor);

  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  for (const cursor of cursors) drawCursor(ctx, cursor, toScreen(camera, cursor));
}

function drawObject(ctx: CanvasRenderingContext2D, object: BoardObject, editor: BoardEditor): void {
  const { x, y, w, h, type } = object;
  const color = object.color ?? DEFAULTS[type].color;
  if (type === "connector") {
    drawArrow(ctx, connectorLine(object, editor.lookup), color);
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
  if (object.text && editor.editingId !== object.id && editor.camera.zoom >= TEXT_MIN_ZOOM) {
    drawText(ctx, object, color);
  }
}

function drawSimple(ctx: CanvasRenderingContext2D, objects: readonly BoardObject[], editor: BoardEditor): void {
  ctx.lineWidth = 2 / editor.camera.zoom;
  for (const object of objects) {
    const color = object.color ?? DEFAULTS[object.type].color;
    if (object.type === "connector") {
      const { from, to } = connectorLine(object, editor.lookup);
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
    ctx.fillStyle = "#495057";
    ctx.fillText(text, x, y - LINE_HEIGHT - 2);
    return;
  }
  let lines = wrapped.get(object);
  if (!lines) {
    lines = wrapText(text, Math.max(1, w - 2 * PADDING), (s) => ctx.measureText(s).width);
    wrapped.set(object, lines);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = type === "text" ? color : INK;
  const centered = type === "rect" || type === "ellipse";
  ctx.textAlign = centered ? "center" : "left";
  const left = centered ? x + w / 2 : x + PADDING;
  const top = centered
    ? Math.max(y + PADDING, y + (h - lines.length * LINE_HEIGHT) / 2)
    : y + PADDING;
  lines.forEach((line, i) => ctx.fillText(line, left, top + i * LINE_HEIGHT));
  ctx.restore();
}

function drawArrow(ctx: CanvasRenderingContext2D, { from, to }: Line, color: string): void {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const head = 12;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  for (const side of [-0.45, 0.45]) {
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - head * Math.cos(angle + side), to.y - head * Math.sin(angle + side));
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
