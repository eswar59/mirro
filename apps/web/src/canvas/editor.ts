import {
  type AiRun,
  type BoardObject,
  type CreateObjectInput,
  type ObjectType,
  type UpdateObjectInput,
  aiRunsOf,
  compareLayers,
  createObject,
  deleteObjects,
  getObject,
  listAiRuns,
  listObjects,
  objectsOf,
  topLayer,
  undoAiRun,
  updateObject,
} from "@mirro/shared";
import * as Y from "yjs";
import { type ClipObject, parseClip, pasteInputs, toClip } from "./clipboard";
import {
  type Camera,
  FRAME_TITLE,
  type Handle,
  MIN_ZOOM,
  type Point,
  type Rect,
  boundsOf,
  contentsOf,
  handleAt,
  hitTest,
  inside,
  rectBetween,
  resize,
  scaleRect,
  toBoard,
  unionOf,
  zoomAt,
} from "./geometry";
import { SpatialIndex } from "./spatial";

export type Tool = "select" | "hand" | ObjectType;

type Starts = Map<string, BoardObject>;

type Gesture =
  | { kind: "pan"; startCamera: Camera; startScreen: Point }
  | { kind: "move"; starts: Starts; from: Point }
  | { kind: "resize"; starts: Starts; box: Rect; handle: Handle; from: Point }
  | { kind: "box"; from: Point; to: Point; keep: ReadonlySet<string> }
  | { kind: "create"; type: ObjectType; from: Point; to: Point };

const HIT_PIXELS = 8;
const CLICK_PIXELS = 4;
const SHOW_MARGIN = 80;
/** How far each paste or duplicate lands from the last one. */
const PASTE_STEP = 20;
/** Space between the board and an inserted template. */
const TEMPLATE_GAP = 200;
/** Undoing an AI run is not in anyone's Ctrl+Z history: it is its own action. */
const AI_UNDO = "ai-undo";

/** Size and colour of an object made with a single click. */
export const DEFAULTS: Record<ObjectType, { w: number; h: number; color: string }> = {
  sticky: { w: 160, h: 160, color: "#ffe066" },
  rect: { w: 180, h: 100, color: "#d0ebff" },
  ellipse: { w: 160, h: 110, color: "#d3f9d8" },
  text: { w: 200, h: 40, color: "#212529" },
  connector: { w: 160, h: 0, color: "#495057" },
  frame: { w: 480, h: 320, color: "#ffffff" },
};

export const COLORS = [
  { name: "Yellow", value: "#ffe066" },
  { name: "Orange", value: "#ffc078" },
  { name: "Red", value: "#ffa8a8" },
  { name: "Pink", value: "#fcc2d7" },
  { name: "Purple", value: "#d0bfff" },
  { name: "Blue", value: "#d0ebff" },
  { name: "Green", value: "#d3f9d8" },
  { name: "Grey", value: "#dee2e6" },
  { name: "White", value: "#ffffff" },
  { name: "Black", value: "#212529" },
] as const;

/**
 * What the canvas does, without React or the DOM, so that tests can drive it.
 * Every change is written to the Y.Doc straight away; sync takes it from there.
 */
export class BoardEditor {
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  tool: Tool = "select";
  selectedIds: ReadonlySet<string> = new Set();
  editingId: string | null = null;
  canEdit = false;
  /** Goes up on every change, so the UI knows when to redraw. */
  version = 0;
  /** What the AI has done on this board, newest first. */
  aiRuns: AiRun[] = [];

  private readonly objects = new Map<string, BoardObject>();
  private sorted: BoardObject[] | null = null;
  private readonly index = new SpatialIndex();
  /** A connector's bounds follow the objects it is attached to. */
  private readonly connectors = new Set<string>();
  private gesture: Gesture | null = null;
  private readonly undoManager: Y.UndoManager;
  private readonly listeners = new Set<() => void>();
  /** Marks edits made here. Undo tracks only these, never other people's. */
  private readonly origin = {};
  /** Copied here too, for when the system clipboard is not available. */
  private clipboard: string | null = null;
  private pastes = { text: "", count: 0 };

  constructor(readonly doc: Y.Doc) {
    for (const object of listObjects(doc)) this.objects.set(object.id, object);
    for (const id of this.objects.keys()) this.reindex(id);
    objectsOf(doc).observeDeep(this.onObjectsChanged);
    this.aiRuns = listAiRuns(doc);
    aiRunsOf(doc).observeDeep(this.onRunsChanged);
    this.undoManager = new Y.UndoManager(objectsOf(doc), {
      trackedOrigins: new Set([this.origin]),
      // Steps are split by hand (see startStep), so a slow drag is still one step.
      captureTimeout: Number.MAX_SAFE_INTEGER,
    });
  }

  destroy(): void {
    objectsOf(this.doc).unobserveDeep(this.onObjectsChanged);
    aiRunsOf(this.doc).unobserveDeep(this.onRunsChanged);
    this.undoManager.destroy();
    this.listeners.clear();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Back to front. */
  get ordered(): readonly BoardObject[] {
    this.sorted ??= [...this.objects.values()].sort(compareLayers);
    return this.sorted;
  }

  lookup = (id: string): BoardObject | undefined => this.objects.get(id);

  /** Back to front: the objects that may overlap `area` (a frame's title counts as part of it). */
  inArea(area: Rect): BoardObject[] {
    const ids = this.index.query(area);
    // Sorting a few is cheaper than walking all; filtering the sorted list is cheaper for many.
    if (ids.size * 8 > this.objects.size) return this.ordered.filter((o) => ids.has(o.id));
    return [...ids].map((id) => this.objects.get(id)!).sort(compareLayers);
  }

  /** The selected objects, back to front. */
  get selection(): BoardObject[] {
    return this.ordered.filter((o) => this.selectedIds.has(o.id));
  }

  /** The one selected object, when exactly one is selected. */
  get selected(): BoardObject | undefined {
    return this.selectedIds.size === 1 ? this.objects.get([...this.selectedIds][0]!) : undefined;
  }

  get selectedId(): string | null {
    return this.selected?.id ?? null;
  }

  /** The box with resize handles: one shape, or the outline of several objects. Null for a lone connector. */
  get selectionBox(): Rect | null {
    const { selection } = this;
    if (selection.length === 1 && selection[0]!.type === "connector") return null;
    return unionOf(selection.map((o) => boundsOf(o, this.lookup)));
  }

  /** The rectangle being dragged to select, if any. */
  get marquee(): Rect | null {
    return this.gesture?.kind === "box" ? rectBetween(this.gesture.from, this.gesture.to) : null;
  }

  /** The shape being drawn, before the mouse button is released. */
  get draft(): { type: ObjectType; from: Point; to: Point } | null {
    return this.gesture?.kind === "create" ? this.gesture : null;
  }

  setTool(tool: Tool): void {
    this.tool = this.canEdit || tool === "hand" ? tool : "select";
    this.stopEditing();
    this.changed();
  }

  setCanEdit(canEdit: boolean): void {
    if (canEdit === this.canEdit) return;
    this.canEdit = canEdit;
    if (!canEdit) {
      this.gesture = null;
      this.editingId = null;
      this.tool = "select";
    }
    this.changed();
  }

  select(ids: Iterable<string>): void {
    this.selectedIds = new Set([...ids].filter((id) => this.objects.has(id)));
    this.changed();
  }

  selectAll(): void {
    this.stopEditing();
    this.select(this.objects.keys());
  }

  clearSelection(): void {
    this.stopEditing();
    this.select([]);
  }

  /** `add`: Shift is held, so the selection grows (or shrinks) instead of being replaced. */
  pointerDown(screen: Point, { add = false }: { add?: boolean } = {}): void {
    this.stopEditing();
    const p = toBoard(this.camera, screen);
    this.gesture = this.beginGesture(screen, p, add);
    this.changed();
  }

  pointerMove(screen: Point): void {
    const { gesture } = this;
    if (!gesture) return;
    const p = toBoard(this.camera, screen);
    const dx = Math.round(p.x - ("from" in gesture ? gesture.from.x : 0));
    const dy = Math.round(p.y - ("from" in gesture ? gesture.from.y : 0));
    switch (gesture.kind) {
      case "pan": {
        const { startCamera, startScreen } = gesture;
        this.camera = {
          ...startCamera,
          x: startCamera.x - (screen.x - startScreen.x) / startCamera.zoom,
          y: startCamera.y - (screen.y - startScreen.y) / startCamera.zoom,
        };
        break;
      }
      case "move":
        this.moveFrom(gesture.starts, dx, dy);
        break;
      case "resize": {
        const box = resize(gesture.box, gesture.handle, dx, dy);
        this.applyAll(gesture.starts, (start) => scaleRect(start, gesture.box, box));
        break;
      }
      case "box": {
        gesture.to = p;
        const area = rectBetween(gesture.from, p);
        const caught = this.inArea(area).filter((o) => inside(boundsOf(o, this.lookup), area)).map((o) => o.id);
        this.selectedIds = new Set([...gesture.keep, ...caught]);
        break;
      }
      case "create":
        gesture.to = p;
        break;
    }
    this.changed();
  }

  pointerUp(): void {
    const { gesture } = this;
    this.gesture = null;
    if (gesture?.kind === "create") this.finishCreate(gesture);
    this.changed();
  }

  doubleClick(screen: Point): void {
    const hit = this.hit(toBoard(this.camera, screen));
    if (hit) this.startEditing(hit.id);
  }

  wheel(screen: Point, dx: number, dy: number, zooming: boolean): void {
    if (zooming) this.camera = zoomAt(this.camera, screen, Math.exp(-dy * 0.002));
    else {
      const { x, y, zoom } = this.camera;
      this.camera = { x: x + dx / zoom, y: y + dy / zoom, zoom };
    }
    this.changed();
  }

  startEditing(id: string): void {
    const object = this.objects.get(id);
    if (!this.canEdit || !object || object.type === "connector") return;
    this.startStep();
    this.selectedIds = new Set([id]);
    this.editingId = id;
    this.changed();
  }

  stopEditing(): void {
    if (!this.editingId) return;
    this.editingId = null;
    this.changed();
  }

  setText(id: string, text: string): void {
    this.update(id, { text });
  }

  /** Also deletes connectors attached to what is deleted. */
  deleteSelected(): void {
    if (!this.canEdit || this.selectedIds.size === 0) return;
    this.startStep();
    deleteObjects(this.doc, this.selectedIds, this.origin);
  }

  /** The arrow keys: moves the selection, and what is inside selected frames. */
  nudge(dx: number, dy: number): void {
    if (!this.canEdit || this.selectedIds.size === 0) return;
    this.startStep();
    this.moveFrom(this.movingSet(), dx, dy);
  }

  setColor(color: string): void {
    if (!this.canEdit || this.selectedIds.size === 0) return;
    this.startStep();
    this.doc.transact(() => {
      for (const id of this.selectedIds) updateObject(this.doc, id, { color }, this.origin);
    }, this.origin);
  }

  /** In front of everything, keeping their order among themselves. */
  bringToFront(): void {
    const top = topLayer(this.doc);
    this.relayer((i) => top + 1 + i);
  }

  /** Behind everything else (frames always stay at the very back). */
  sendToBack(): void {
    const bottom = Math.min(0, ...this.ordered.map((o) => o.z));
    const count = this.selectedIds.size;
    this.relayer((i) => bottom - count + i);
  }

  /** The selection as clipboard text. Selected frames bring their contents along. */
  copy(): string | null {
    const objects = this.copySet();
    if (objects.length === 0) return null;
    this.clipboard = toClip(objects, this.lookup);
    this.pastes = { text: this.clipboard, count: 0 };
    return this.clipboard;
  }

  cut(): string | null {
    if (!this.canEdit) return null;
    const text = this.copy();
    this.deleteSelected();
    return text;
  }

  /**
   * Our objects become new copies; any other text becomes a sticky note around
   * the screen point `at`. Each paste of the same copy lands a little further along.
   * Without text (no system clipboard), what was last copied here is pasted.
   */
  paste(clipboardText?: string | null, at?: Point): void {
    const text = clipboardText || this.clipboard;
    if (!this.canEdit || !text) return;
    const clip = parseClip(text);
    if (!clip) {
      const note = text.trim().slice(0, 10_000);
      if (note) this.pasteObjects([{ id: "note", type: "sticky", text: note, ...this.noteAt(at) }], { x: 0, y: 0 });
      return;
    }
    this.pastes = this.pastes.text === text ? { text, count: this.pastes.count + 1 } : { text, count: 1 };
    const step = this.pastes.count * PASTE_STEP;
    this.pasteObjects(clip, { x: step, y: step });
  }

  /** Adds the objects to the right of everything on the board, as one undo step. Returns where they went. */
  insertTemplate(objects: readonly ClipObject[]): Rect | null {
    if (!this.canEdit) return null;
    const shapes = objects.filter((o) => o.type !== "connector");
    const box = unionOf(shapes.map((o) => ({ x: o.x ?? 0, y: o.y ?? 0, w: o.w ?? 0, h: o.h ?? 0 })));
    if (!box) return null;
    const board = unionOf(this.ordered.map((o) => boundsOf(o, this.lookup)));
    const at = board ? { x: board.x + board.w + TEMPLATE_GAP, y: board.y } : { x: 0, y: 0 };
    const offset = { x: at.x - box.x, y: at.y - box.y };
    this.pasteObjects(objects, offset);
    return { ...box, x: at.x, y: at.y };
  }

  duplicate(): void {
    const objects = this.copySet();
    if (!this.canEdit || objects.length === 0) return;
    const clip = parseClip(toClip(objects, this.lookup));
    if (clip) this.pasteObjects(clip, { x: PASTE_STEP, y: PASTE_STEP });
  }

  undo(): void {
    if (this.canEdit) this.undoManager.undo();
  }

  redo(): void {
    if (this.canEdit) this.undoManager.redo();
  }

  private beginGesture(screen: Point, p: Point, add: boolean): Gesture {
    const pan: Gesture = { kind: "pan", startCamera: this.camera, startScreen: screen };
    if (this.tool === "hand") return pan;
    if (this.tool !== "select") return { kind: "create", type: this.tool, from: p, to: p };

    const box = this.selectionBox;
    if (this.canEdit && box && !add) {
      const handle = handleAt(box, p, HIT_PIXELS / this.camera.zoom);
      if (handle) {
        this.startStep();
        return { kind: "resize", starts: this.snapshot(this.selectedIds), box, handle, from: p };
      }
    }
    const hit = this.hit(p);
    if (!hit) {
      if (!add) this.selectedIds = new Set();
      // Dragging an empty spot selects with a box. People who may only look pan instead.
      return this.canEdit ? { kind: "box", from: p, to: p, keep: new Set(this.selectedIds) } : pan;
    }
    if (add) {
      const next = new Set(this.selectedIds);
      if (next.has(hit.id)) next.delete(hit.id);
      else next.add(hit.id);
      this.selectedIds = next;
      if (!next.has(hit.id)) return pan;
    } else if (!this.selectedIds.has(hit.id)) {
      this.selectedIds = new Set([hit.id]);
    }
    if (!this.canEdit) return pan;
    this.startStep();
    return { kind: "move", starts: this.movingSet(), from: p };
  }

  /**
   * What moves with the selection: the selected objects and everything inside
   * selected frames. A Set, so an object inside a frame that is also selected
   * still moves only once.
   */
  private movingSet(): Starts {
    const ids = new Set(this.selectedIds);
    for (const object of this.selection) {
      if (object.type !== "frame") continue;
      for (const inner of contentsOf(object, this.ordered, this.lookup)) ids.add(inner.id);
    }
    // A connector with both ends attached follows its objects by itself.
    for (const id of ids) {
      const o = this.objects.get(id);
      if (o?.type === "connector" && o.from && o.to && this.objects.has(o.from) && this.objects.has(o.to)) {
        ids.delete(id);
      }
    }
    return this.snapshot(ids);
  }

  /** What a copy takes: the selection, frame contents, and connectors whose both ends are in it. */
  private copySet(): BoardObject[] {
    const ids = new Set([...this.selectedIds, ...this.movingSet().keys()]);
    for (const o of this.ordered) {
      if (o.type === "connector" && o.from && o.to && ids.has(o.from) && ids.has(o.to)) ids.add(o.id);
    }
    return this.ordered.filter((o) => ids.has(o.id));
  }

  private snapshot(ids: Iterable<string>): Starts {
    const starts: Starts = new Map();
    for (const id of ids) {
      const object = this.objects.get(id);
      if (object) starts.set(id, object);
    }
    return starts;
  }

  private moveFrom(starts: Starts, dx: number, dy: number): void {
    this.applyAll(starts, (start) => ({ x: start.x + dx, y: start.y + dy }));
  }

  /** One change per object, all in one transaction, so others see the group move together. */
  private applyAll(starts: Starts, patch: (start: BoardObject) => UpdateObjectInput): void {
    if (!this.canEdit) return;
    this.doc.transact(() => {
      for (const [id, start] of starts) {
        // False means someone deleted it while we were working on it.
        if (!updateObject(this.doc, id, patch(start), this.origin)) starts.delete(id);
      }
    }, this.origin);
    if (starts.size === 0) this.gesture = null;
  }

  private relayer(z: (index: number) => number): void {
    const { selection } = this;
    if (!this.canEdit || selection.length === 0) return;
    this.startStep();
    this.doc.transact(() => {
      selection.forEach((o, i) => updateObject(this.doc, o.id, { z: z(i) }, this.origin));
    }, this.origin);
  }

  /** One transaction, so one undo step and one update for everyone. */
  private pasteObjects(clip: readonly ClipObject[], offset: Point): void {
    const items = pasteInputs(clip, offset);
    const top = topLayer(this.doc);
    this.startStep();
    this.doc.transact(() => {
      items.forEach(({ id, input }, i) => createObject(this.doc, { ...input, z: top + 1 + i }, this.origin, id));
    }, this.origin);
    this.tool = "select";
    this.select(items.map((item) => item.id));
  }

  private noteAt(at: Point | undefined): Rect {
    const { w, h } = DEFAULTS.sticky;
    const c = toBoard(this.camera, at ?? { x: 400, y: 300 });
    return { x: Math.round(c.x - w / 2), y: Math.round(c.y - h / 2), w, h };
  }

  private finishCreate({ type, from, to }: { type: ObjectType; from: Point; to: Point }): void {
    const clicked = Math.hypot(to.x - from.x, to.y - from.y) * this.camera.zoom < CLICK_PIXELS;
    const { w, h, color } = DEFAULTS[type];
    let input: CreateObjectInput;
    if (type === "connector") {
      const end = clicked ? { x: from.x + w, y: from.y + h } : to;
      const source = this.attachable(from);
      const target = this.attachable(end);
      input = { type, color, x: from.x, y: from.y, w: end.x - from.x, h: end.y - from.y };
      if (source) input.from = source.id;
      if (target && target !== source) input.to = target.id;
    } else if (clicked) {
      input = { type, color, x: from.x - w / 2, y: from.y - h / 2, w, h };
    } else {
      input = { type, color, ...rectBetween(from, to) };
    }
    for (const key of ["x", "y", "w", "h"] as const) input[key] = Math.round(input[key] ?? 0);

    this.startStep();
    const id = createObject(this.doc, input, this.origin);
    this.selectedIds = new Set([id]);
    this.tool = "select";
    // A new undo step, so undo first removes the typing and then the object.
    if (type === "sticky" || type === "text") this.startEditing(id);
  }

  /** Removes everything one AI run made, for everyone. Any editor can do it. */
  undoAiRun(runId: string): boolean {
    return this.canEdit && undoAiRun(this.doc, runId, AI_UNDO);
  }

  /** Moves and zooms the camera so the area fills a view of this size (never zooming in past 100%). */
  showArea(area: Rect, width: number, height: number): void {
    const zoom = Math.max(
      MIN_ZOOM,
      Math.min(1, width / (area.w + 2 * SHOW_MARGIN), height / (area.h + 2 * SHOW_MARGIN)),
    );
    this.camera = {
      x: area.x + area.w / 2 - width / 2 / zoom,
      y: area.y + area.h / 2 - height / 2 / zoom,
      zoom,
    };
    this.changed();
  }

  private hit(p: Point): BoardObject | undefined {
    const tolerance = HIT_PIXELS / this.camera.zoom;
    return hitTest(this.inArea(around(p, tolerance)), p, tolerance, this.lookup);
  }

  private attachable(p: Point): BoardObject | undefined {
    const shapes = this.inArea(around(p, 0)).filter((o) => o.type !== "connector" && o.type !== "frame");
    return hitTest(shapes, p, 0, this.lookup);
  }

  private update(id: string, patch: UpdateObjectInput): void {
    // False means someone deleted the object while we were working on it.
    if (this.canEdit && !updateObject(this.doc, id, patch, this.origin)) this.gesture = null;
  }

  private startStep(): void {
    this.undoManager.stopCapturing();
  }

  private onObjectsChanged = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    const ids = new Set<string>();
    for (const event of events) {
      // path is [] when objects were added or removed, else [object id, ...].
      if (event.path.length > 0) ids.add(String(event.path[0]));
      else for (const id of event.changes.keys.keys()) ids.add(id);
    }
    for (const id of ids) {
      const object = getObject(this.doc, id);
      if (object) this.objects.set(id, object);
      else this.objects.delete(id);
    }
    for (const id of ids) this.reindex(id);
    for (const id of this.connectors) {
      const c = this.objects.get(id)!;
      if (!ids.has(id) && ((c.from && ids.has(c.from)) || (c.to && ids.has(c.to)))) this.reindex(id);
    }
    this.sorted = null;
    if ([...this.selectedIds].some((id) => !this.objects.has(id))) {
      this.selectedIds = new Set([...this.selectedIds].filter((id) => this.objects.has(id)));
    }
    if (this.editingId && !this.objects.has(this.editingId)) this.editingId = null;
    this.changed();
  };

  private reindex(id: string): void {
    const object = this.objects.get(id);
    if (object?.type === "connector") this.connectors.add(id);
    else this.connectors.delete(id);
    if (!object) return this.index.delete(id);
    const r = boundsOf(object, this.lookup);
    this.index.set(id, object.type === "frame" ? { ...r, y: r.y - FRAME_TITLE, h: r.h + FRAME_TITLE } : r);
  }

  private onRunsChanged = (): void => {
    this.aiRuns = listAiRuns(this.doc);
    this.changed();
  };

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

const around = (p: Point, r: number): Rect => ({ x: p.x - r, y: p.y - r, w: 2 * r, h: 2 * r });
