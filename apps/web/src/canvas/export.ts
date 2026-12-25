import type { BoardObject } from "@mirro/shared";
import { DEFAULTS } from "./editor";
import { type Lookup, type Rect, arrowHead, boundsOf, connectorLine, unionOf } from "./geometry";
import {
  FONT,
  FONT_FAMILY,
  FONT_SIZE,
  FRAME_INK,
  INK,
  LINE_HEIGHT,
  drawObjects,
  textLayout,
  textWidth,
} from "./render";
import { wrapText } from "./text";

export type ExportFormat = "png" | "svg" | "pdf";

/** Room around the objects: frame titles and arrow heads reach past their rectangles. */
const PADDING = 40;
const PAPER = "#ffffff";
/** Two pixels per board unit when it fits, so the picture stays sharp when zoomed. */
const MAX_SCALE = 2;
const MAX_SIDE = 16_000;
const MAX_PIXELS = 40_000_000;
/** The largest page a PDF reader must accept: 200 inches. */
const MAX_PAGE = 14_400;

/** The whole board, every object, wherever the camera is. Null when it is empty. */
export function exportArea(objects: readonly BoardObject[], lookup: Lookup): Rect | null {
  const box = unionOf(objects.map((o) => boundsOf(o, lookup)));
  return box && { x: box.x - PADDING, y: box.y - PADDING, w: box.w + 2 * PADDING, h: box.h + 2 * PADDING };
}

/** Pixels per board unit for a picture of `area`, kept within what browsers can draw. */
export function exportScale(area: Rect): number {
  return Math.min(MAX_SCALE, MAX_SIDE / area.w, MAX_SIDE / area.h, Math.sqrt(MAX_PIXELS / (area.w * area.h)));
}

// XML 1.0 forbids most control characters, even escaped; a stray one would make the file unreadable.
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

export function escapeXml(text: string): string {
  return text
    .replace(NOT_XML, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const n = (value: number): string => String(Math.round(value * 100) / 100);

/** `objects` back to front, as an SVG document. `measure` gives the width of a string in the board font. */
export function toSvg(objects: readonly BoardObject[], lookup: Lookup, measure: (s: string) => number): string {
  const area = exportArea(objects, lookup) ?? { x: 0, y: 0, w: 100, h: 100 };
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(area.w)}" height="${n(area.h)}" ` +
      `viewBox="${n(area.x)} ${n(area.y)} ${n(area.w)} ${n(area.h)}" ` +
      `font-family="${escapeXml(FONT_FAMILY)}" font-size="${FONT_SIZE}">`,
    `<rect x="${n(area.x)}" y="${n(area.y)}" width="${n(area.w)}" height="${n(area.h)}" fill="${PAPER}"/>`,
  ];
  objects.forEach((object, index) => {
    parts.push(`<g data-id="${escapeXml(object.id)}">${svgShape(object, lookup)}${svgText(object, index, measure)}</g>`);
  });
  parts.push("</svg>");
  return parts.join("\n");
}

function svgShape(object: BoardObject, lookup: Lookup): string {
  const { type, x, y, w, h } = object;
  const color = escapeXml(object.color ?? DEFAULTS[type].color);
  const box = `x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"`;
  switch (type) {
    case "connector": {
      const line = connectorLine(object, lookup);
      const { from, to } = line;
      const [a, b] = arrowHead(line);
      const d = `M${n(from.x)} ${n(from.y)}L${n(to.x)} ${n(to.y)}M${n(a.x)} ${n(a.y)}L${n(to.x)} ${n(to.y)}L${n(b.x)} ${n(b.y)}`;
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="2"/>`;
    }
    case "ellipse":
      return `<ellipse cx="${n(x + w / 2)}" cy="${n(y + h / 2)}" rx="${n(w / 2)}" ry="${n(h / 2)}" fill="${color}" stroke="#495057" stroke-width="1.5"/>`;
    case "frame":
      return `<rect ${box} fill="${color}" stroke="#adb5bd" stroke-width="1.5"/>`;
    case "rect":
      return `<rect ${box} fill="${color}" stroke="#495057" stroke-width="1.5"/>`;
    case "sticky":
      return `<rect ${box} fill="${color}"/>`;
    case "text":
      return "";
  }
}

function svgText(object: BoardObject, index: number, measure: (s: string) => number): string {
  const { type, x, y, w, h, text } = object;
  if (!text || type === "connector") return "";
  if (type === "frame") {
    return `<text x="${n(x)}" y="${n(y - LINE_HEIGHT - 2)}" dominant-baseline="hanging" fill="${FRAME_INK}" xml:space="preserve">${escapeXml(text)}</text>`;
  }
  const lines = wrapText(text, textWidth(object), measure);
  const { centered, left, top } = textLayout(object, lines.length);
  const color = type === "text" ? escapeXml(object.color ?? DEFAULTS.text.color) : INK;
  const clip = `clip-${index}`;
  const spans = lines
    .map((line, i) => `<tspan x="${n(left)}" y="${n(top + i * LINE_HEIGHT)}">${escapeXml(line)}</tspan>`)
    .join("");
  return (
    `<clipPath id="${clip}"><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"/></clipPath>` +
    `<text clip-path="url(#${clip})" dominant-baseline="hanging" fill="${color}"` +
    `${centered ? ' text-anchor="middle"' : ""} xml:space="preserve">${spans}</text>`
  );
}

/** The whole board drawn on a new canvas, in full detail. */
export function toCanvas(objects: readonly BoardObject[], lookup: Lookup): HTMLCanvasElement {
  const area = exportArea(objects, lookup) ?? { x: 0, y: 0, w: 100, h: 100 };
  const scale = exportScale(area);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(area.w * scale));
  canvas.height = Math.max(1, Math.round(area.h * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, -area.x * scale, -area.y * scale);
  drawObjects(ctx, objects, { lookup, zoom: 1, editingId: null });
  return canvas;
}

/**
 * A one-page PDF showing a JPEG picture. PDF is mostly plain text: numbered objects,
 * then a table (xref) of where each one starts, in bytes, so a reader can jump to it.
 */
export function toPdf(
  jpeg: Uint8Array,
  image: { width: number; height: number },
  page: { width: number; height: number },
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (body: string, stream?: Uint8Array) => {
    offsets.push(length);
    write(`${offsets.length} 0 obj\n${body}\n`);
    if (stream) {
      write("stream\n");
      write(stream);
      write("\nendstream\n");
    }
    write("endobj\n");
  };
  const W = n(page.width);
  const H = n(page.height);
  const draw = encoder.encode(`q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`);

  write("%PDF-1.4\n%\u00e2\u00e3\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  object(
    `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`,
    jpeg,
  );
  object(`<< /Length ${draw.length} >>`, draw);
  const xref = length;
  write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) write(`${String(offset).padStart(10, "0")} 00000 n \n`);
  write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const pdf = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    pdf.set(chunk, at);
    at += chunk.length;
  }
  return pdf;
}

/** PDF pages are measured in points (1/72 inch); a CSS pixel is 1/96 inch. */
export function pageSize(area: Rect): { width: number; height: number } {
  const k = Math.min(0.75, MAX_PAGE / area.w, MAX_PAGE / area.h);
  return { width: area.w * k, height: area.h * k };
}

const blobOf = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture is too large"))), type, quality),
  );

export async function exportBoard(format: ExportFormat, objects: readonly BoardObject[], lookup: Lookup): Promise<Blob> {
  if (format === "svg") {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = FONT;
    return new Blob([toSvg(objects, lookup, (s) => ctx.measureText(s).width)], { type: "image/svg+xml" });
  }
  const canvas = toCanvas(objects, lookup);
  if (format === "png") return blobOf(canvas, "image/png");
  const jpeg = new Uint8Array(await (await blobOf(canvas, "image/jpeg", 0.92)).arrayBuffer());
  const area = exportArea(objects, lookup) ?? { x: 0, y: 0, w: 100, h: 100 };
  const pdf = toPdf(jpeg, { width: canvas.width, height: canvas.height }, pageSize(area));
  return new Blob([pdf], { type: "application/pdf" });
}

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
