import { type BoardObject, createObject, listObjects } from "@mirro/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BoardEditor } from "../src/canvas/editor";
import { escapeXml, exportArea, exportScale, pageSize, toPdf, toSvg } from "../src/canvas/export";
import { boundsOf, contentsOf, inside, intersects } from "../src/canvas/geometry";
import { TEMPLATES } from "../src/canvas/templates";

const measure = (s: string) => s.length * 8;

function board() {
  const doc = new Y.Doc();
  const a = createObject(doc, { type: "sticky", x: 0, y: 0, w: 160, h: 160, text: "Near" });
  const b = createObject(doc, { type: "ellipse", x: 900_000, y: -400_000, w: 100, h: 80, text: "Far away" });
  createObject(doc, { type: "connector", x: 0, y: 0, w: 0, h: 0, from: a, to: b });
  createObject(doc, { type: "frame", x: -500, y: -500, w: 300, h: 200, text: "Frame" });
  createObject(doc, { type: "text", x: 50, y: 300, w: 200, h: 40, text: "Label", color: "#1971c2" });
  const editor = new BoardEditor(doc);
  editor.setCanEdit(true);
  return { doc, editor };
}

describe("export", () => {
  it("puts every object in the SVG, wherever the camera is", () => {
    const { editor } = board();
    editor.showArea({ x: 0, y: 0, w: 10, h: 10 }, 800, 600);
    const svg = toSvg(editor.ordered, editor.lookup, measure);
    for (const object of editor.ordered) expect(svg).toContain(`data-id="${object.id}"`);
    expect(svg.match(/<g data-id=/g)).toHaveLength(5);
    expect(svg).toContain(">Far away</tspan>");
    expect(svg).toContain(">Frame</text>");
    expect(svg).toContain("<path d=");
    expect(svg).toContain("<ellipse");
  });

  it("frames the whole board with room to spare, and no more", () => {
    const { editor } = board();
    const area = exportArea(editor.ordered, editor.lookup)!;
    for (const object of editor.ordered) expect(inside(boundsOf(object, editor.lookup), area)).toBe(true);
    expect(area.x).toBe(-540);
    expect(area.x + area.w).toBe(900_100 + 40);
    expect(exportArea([], editor.lookup)).toBeNull();
  });

  it("escapes text in the SVG, so a note cannot add tags or break the file", () => {
    const doc = new Y.Doc();
    const nasty = `<script>alert("hi")</script> & 'quotes' ]]> \u0000\u0007end`;
    createObject(doc, { type: "sticky", x: 0, y: 0, w: 2000, h: 160, text: nasty });
    createObject(doc, { type: "frame", x: 0, y: 300, w: 200, h: 100, text: "</text><svg onload=alert(1)>" });
    const editor = new BoardEditor(doc);
    const svg = toSvg(editor.ordered, editor.lookup, measure);
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("<svg onload");
    expect(svg).toContain("&lt;script&gt;alert(&quot;hi&quot;)&lt;/script&gt; &amp; &apos;quotes&apos; ]]&gt; end");
    expect(svg).not.toMatch(/[\u0000-\u0008]/);
    expect(escapeXml(`a"b'c<d>e&f`)).toBe("a&quot;b&apos;c&lt;d&gt;e&amp;f");
  });

  it("wraps long text into lines that fit the note", () => {
    const doc = new Y.Doc();
    createObject(doc, { type: "sticky", x: 0, y: 0, w: 160, h: 160, text: "one two three four five six" });
    const editor = new BoardEditor(doc);
    const svg = toSvg(editor.ordered, editor.lookup, measure);
    expect(svg.match(/<tspan/g)!.length).toBeGreaterThan(1);
  });

  it("keeps a picture of a huge board within what a browser can draw", () => {
    expect(exportScale({ x: 0, y: 0, w: 1000, h: 500 })).toBe(2);
    for (const area of [{ x: 0, y: 0, w: 1e6, h: 300 }, { x: 0, y: 0, w: 50_000, h: 50_000 }]) {
      const scale = exportScale(area);
      expect(area.w * scale).toBeLessThanOrEqual(16_000);
      expect(area.w * scale * area.h * scale).toBeLessThanOrEqual(40_000_001);
    }
    expect(pageSize({ x: 0, y: 0, w: 800, h: 400 })).toEqual({ width: 600, height: 300 });
    expect(Math.max(...Object.values(pageSize({ x: 0, y: 0, w: 1e6, h: 10 })))).toBeLessThanOrEqual(14_400);
  });

  it("writes a PDF whose table points at every object, with the picture inside unchanged", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0x0a, 0xff, 0xd9]);
    const pdf = toPdf(jpeg, { width: 40, height: 20 }, { width: 30, height: 15 });
    const text = new TextDecoder("latin1").decode(pdf);
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text.endsWith("%%EOF\n")).toBe(true);
    const startxref = Number(/startxref\n(\d+)\n/.exec(text)![1]);
    expect(text.slice(startxref, startxref + 4)).toBe("xref");
    const offsets = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    expect(offsets).toHaveLength(5);
    // Object 0 is the free-list head, so the table and the trailer count six entries.
    expect(text).toContain("xref\n0 6\n0000000000 65535 f \n");
    expect(text).toContain("/Size 6 /Root 1 0 R");
    offsets.forEach((offset, i) => expect(text.slice(offset).startsWith(`${i + 1} 0 obj`)).toBe(true));
    expect(text).toContain("/Width 40 /Height 20");
    expect(text).toContain("/MediaBox [0 0 30 15]");
    expect(text).toContain(`/Length ${jpeg.length} >>`);
    const at = text.indexOf("stream\n", text.indexOf("/DCTDecode")) + "stream\n".length;
    expect([...pdf.slice(at, at + jpeg.length)]).toEqual([...jpeg]);
  });
});

describe("templates", () => {
  it.each(Object.keys(TEMPLATES) as (keyof typeof TEMPLATES)[])("%s goes in as one undo step, beside the board", (name) => {
    const { doc, editor } = board();
    const before = listObjects(doc).length;
    const area = editor.insertTemplate(TEMPLATES[name].objects)!;
    const added = listObjects(doc).length - before;
    expect(added).toBe(TEMPLATES[name].objects.length);
    const old = listObjects(doc).filter((o) => !editor.selectedIds.has(o.id));
    for (const o of old) expect(intersects(boundsOf(o, editor.lookup), area)).toBe(false);
    editor.undo();
    expect(listObjects(doc)).toHaveLength(before);
    editor.redo();
    expect(listObjects(doc)).toHaveLength(before + added);
  });

  it("gives new ids and keeps the journey's arrows attached to its stages", () => {
    const doc = new Y.Doc();
    const editor = new BoardEditor(doc);
    editor.setCanEdit(true);
    editor.insertTemplate(TEMPLATES.journey.objects);
    const objects = listObjects(doc);
    const ids = new Set(objects.map((o) => o.id));
    const arrows = objects.filter((o) => o.type === "connector");
    expect(arrows).toHaveLength(4);
    for (const arrow of arrows) {
      expect(ids.has(arrow.from!)).toBe(true);
      expect(editor.lookup(arrow.to!)?.type).toBe("frame");
    }
    expect(ids.has("stage-0")).toBe(false);
  });

  it("puts each note inside a frame, so moving a frame takes its notes", () => {
    for (const template of Object.values(TEMPLATES)) {
      const doc = new Y.Doc();
      const editor = new BoardEditor(doc);
      editor.setCanEdit(true);
      editor.insertTemplate(template.objects);
      const frames = editor.ordered.filter((o) => o.type === "frame");
      const notes = editor.ordered.filter((o) => o.type === "sticky");
      const held = new Set(frames.flatMap((f) => contentsOf(f, editor.ordered, editor.lookup)).map((o: BoardObject) => o.id));
      expect(notes.length).toBeGreaterThan(5);
      for (const note of notes) expect(held.has(note.id)).toBe(true);
    }
  });

  it("inserts nothing for someone who cannot edit", () => {
    const doc = new Y.Doc();
    const editor = new BoardEditor(doc);
    editor.setCanEdit(false);
    expect(editor.insertTemplate(TEMPLATES.retro.objects)).toBeNull();
    expect(listObjects(doc)).toHaveLength(0);
  });
});
