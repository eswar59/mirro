import {
  type AiRun,
  type BoardObject,
  type CreateObjectInput,
  type ObjectType,
  type UpdateObjectInput,
  aiRunsOf,
  compareLayers,
  createObject,
  deleteObject,
  getObject,
  listAiRuns,
  listObjects,
  objectsOf,
  undoAiRun,
  updateObject,
} from "@mirro/shared";
import * as Y from "yjs";
import {
  type Camera,
  type Handle,
  MIN_ZOOM,
  type Point,
  type Rect,
  handleAt,
  hitTest,
  rectBetween,
  resize,
  toBoard,
  zoomAt,
} from "./geometry";

export type Tool = "select" | "hand" | ObjectType;

type Gesture =
  | { kind: "pan"; startCamera: Camera; startScreen: Point }
  | { kind: "move"; id: string; start: BoardObject; from: Point }
  | { kind: "resize"; id: string; start: Rect; handle: Handle; from: Point }
  | { kind: "create"; type: ObjectType; from: Point; to: Point };

const HIT_PIXELS = 8;
const CLICK_PIXELS = 4;
const SHOW_MARGIN = 80;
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

/**
 * What the canvas does, without React or the DOM, so that tests can drive it.
 * Every change is written to the Y.Doc straight away; sync takes it from there.
 */
export class BoardEditor {
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  tool: Tool = "select";
  selectedId: string | null = null;
  editingId: string | null = null;
  canEdit = false;
  /** Goes up on every change, so the UI knows when to redraw. */
  version = 0;
  /** What the AI has done on this board, newest first. */
  aiRuns: AiRun[] = [];

  private readonly objects = new Map<string, BoardObject>();
  private sorted: BoardObject[] | null = null;
  private gesture: Gesture | null = null;
  private readonly undoManager: Y.UndoManager;
  private readonly listeners = new Set<() => void>();
  /** Marks edits made here. Undo tracks only these, never other people's. */
  private readonly origin = {};

  constructor(readonly doc: Y.Doc) {
    for (const object of listObjects(doc)) this.objects.set(object.id, object);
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

  get selected(): BoardObject | undefined {
    return this.selectedId ? this.objects.get(this.selectedId) : undefined;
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

  pointerDown(screen: Point): void {
    this.stopEditing();
    const p = toBoard(this.camera, screen);
    this.gesture = this.beginGesture(screen, p);
    this.changed();
  }

  pointerMove(screen: Point): void {
    const { gesture } = this;
    if (!gesture) return;
    const p = toBoard(this.camera, screen);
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
        this.update(gesture.id, {
          x: Math.round(gesture.start.x + p.x - gesture.from.x),
          y: Math.round(gesture.start.y + p.y - gesture.from.y),
        });
        break;
      case "resize": {
        const next = resize(
          gesture.start,
          gesture.handle,
          Math.round(p.x - gesture.from.x),
          Math.round(p.y - gesture.from.y),
        );
        this.update(gesture.id, next);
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
    this.selectedId = id;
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

  deleteSelected(): void {
    if (!this.canEdit || !this.selectedId) return;
    this.startStep();
    deleteObject(this.doc, this.selectedId, this.origin);
  }

  undo(): void {
    if (this.canEdit) this.undoManager.undo();
  }

  redo(): void {
    if (this.canEdit) this.undoManager.redo();
  }

  private beginGesture(screen: Point, p: Point): Gesture {
    const pan: Gesture = { kind: "pan", startCamera: this.camera, startScreen: screen };
    if (this.tool === "hand") return pan;
    if (this.tool !== "select") return { kind: "create", type: this.tool, from: p, to: p };

    const { selected } = this;
    if (this.canEdit && selected && selected.type !== "connector") {
      const handle = handleAt(selected, p, HIT_PIXELS / this.camera.zoom);
      if (handle) {
        this.startStep();
        return { kind: "resize", id: selected.id, start: selected, handle, from: p };
      }
    }
    const hit = this.hit(p);
    this.selectedId = hit?.id ?? null;
    if (!hit || !this.canEdit) return pan;
    this.startStep();
    return { kind: "move", id: hit.id, start: hit, from: p };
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
    this.selectedId = id;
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
    return hitTest(this.ordered, p, HIT_PIXELS / this.camera.zoom, this.lookup);
  }

  private attachable(p: Point): BoardObject | undefined {
    const shapes = this.ordered.filter((o) => o.type !== "connector" && o.type !== "frame");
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
    this.sorted = null;
    if (this.selectedId && !this.objects.has(this.selectedId)) this.selectedId = null;
    if (this.editingId && !this.objects.has(this.editingId)) this.editingId = null;
    this.changed();
  };

  private onRunsChanged = (): void => {
    this.aiRuns = listAiRuns(this.doc);
    this.changed();
  };

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}
