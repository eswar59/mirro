"use client";

import { type JobStatus, type ObjectType, can } from "@mirro/shared";
import { BoardClient, type SyncState, indexedDbStore } from "@mirro/sync-client";
import {
  type CSSProperties,
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { BoardEditor, type Tool } from "./editor";
import { SharePanel } from "./SharePanel";
import { type Point, type Rect, toBoard, toScreen } from "./geometry";
import { type Cursor, FONT_SIZE, LINE_HEIGHT, PADDING, render } from "./render";

const TOOLS: { tool: Tool; label: string }[] = [
  { tool: "select", label: "Select" },
  { tool: "hand", label: "Hand" },
  { tool: "sticky", label: "Sticky" },
  { tool: "rect", label: "Rectangle" },
  { tool: "ellipse", label: "Ellipse" },
  { tool: "text", label: "Text" },
  { tool: "connector", label: "Connector" },
  { tool: "frame", label: "Frame" },
];
const CURSOR_COLORS = ["#e03131", "#2f9e44", "#1971c2", "#9c36b5", "#e8590c", "#0c8599"];
const CURSOR_INTERVAL_MS = 40;
const POLL_MS = 1000;
const TITLE_ROOM = 60;
const JOB_LABELS: Record<JobStatus, string> = {
  queued: "Waiting for the AI…",
  generating: "The AI is drawing…",
  applying: "Placing the diagram…",
  done: "Done. The diagram is on the board.",
  failed: "Failed",
};

interface Session {
  boardId: string;
  token: string;
  client: BoardClient;
  editor: BoardEditor;
}

export function Board({
  boardId,
  syncUrl,
  sessionToken,
}: {
  boardId: string;
  syncUrl: string;
  /** From the login cookie, when the visitor is logged in. A ?token= link wins over it. */
  sessionToken: string | null;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [missingToken, setMissingToken] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped to throw the session away and open the board again from the server.
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const token = takeToken(boardId) ?? sessionToken;
    if (!token) {
      setMissingToken(true);
      return;
    }
    const store = typeof indexedDB === "undefined" ? undefined : indexedDbStore(boardId);
    const client = new BoardClient({ url: syncUrl, boardId, token, store });
    const editor = new BoardEditor(client.doc);
    let reopening = false;
    const stop = client.subscribe(() => {
      const { me, connection, refused } = client.state;
      editor.setCanEdit(connection !== "denied" && !refused && me !== null && can(me.role, "edit"));
      if (refused && !reopening) {
        reopening = true;
        setNotice("You can no longer edit this board, so changes made here that were not saved have been removed.");
        setGeneration((n) => n + 1);
      }
    });
    client.connect();
    setSession({ boardId, token, client, editor });
    return () => {
      stop();
      editor.destroy();
      client.destroy();
    };
  }, [boardId, syncUrl, sessionToken, generation]);

  if (missingToken) {
    return (
      <main className="message">
        <h1>You need to log in to open this board</h1>
        <p>
          <a href={`/login?next=${encodeURIComponent(`/board/${boardId}`)}`}>Log in</a>, or ask the board owner
          for a link.
        </p>
      </main>
    );
  }
  return session && <Workspace {...session} notice={notice} onDismiss={() => setNotice(null)} />;
}

/**
 * Moves ?token=... out of the address bar, so it does not end up in screenshots
 * or in links people copy. A refresh still works in the same tab.
 */
function takeToken(boardId: string): string | null {
  const key = `mirro-token:${boardId}`;
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  if (!token) return sessionStorage.getItem(key);
  sessionStorage.setItem(key, token);
  url.searchParams.delete("token");
  window.history.replaceState(null, "", url);
  return token;
}

function Workspace({
  boardId,
  token,
  client,
  editor,
  notice,
  onDismiss,
}: Session & { notice: string | null; onDismiss: () => void }) {
  useSyncExternalStore(editor.subscribe, () => editor.version, () => 0);
  const state = useSyncExternalStore(client.subscribe, () => client.state, () => client.state);
  const [panel, setPanel] = useState<"ai" | "share" | null>(null);
  const toggle = (name: "ai" | "share") => setPanel(panel === name ? null : name);
  const canManage = state.me !== null && can(state.me.role, "manage");
  useKeyboard(editor);

  return (
    <div className="board">
      <Canvas client={client} editor={editor} />
      <TextBox key={editor.editingId} editor={editor} />
      {notice && (
        <div className="notice" role="alert">
          <span>{notice}</span>
          <button type="button" onClick={onDismiss}>
            OK
          </button>
        </div>
      )}
      <div className="toolbar" role="toolbar" aria-label="Tools">
        {TOOLS.map(({ tool, label }) => (
          <button
            key={tool}
            type="button"
            aria-pressed={editor.tool === tool}
            disabled={!editor.canEdit && isShape(tool)}
            onClick={() => editor.setTool(tool)}
          >
            {label}
          </button>
        ))}
        <span className="divider" />
        <button type="button" disabled={!editor.canEdit} onClick={() => editor.undo()}>
          Undo
        </button>
        <button type="button" disabled={!editor.canEdit} onClick={() => editor.redo()}>
          Redo
        </button>
        <button
          type="button"
          disabled={!editor.canEdit || !editor.selectedId}
          onClick={() => editor.deleteSelected()}
        >
          Delete
        </button>
        <span className="divider" />
        <button type="button" aria-pressed={panel === "ai"} onClick={() => toggle("ai")}>
          AI
        </button>
        {canManage && (
          <button type="button" aria-pressed={panel === "share"} onClick={() => toggle("share")}>
            Share
          </button>
        )}
      </div>
      {panel === "ai" && (
        <AiPanel boardId={boardId} token={token} editor={editor} onClose={() => setPanel(null)} />
      )}
      {panel === "share" && canManage && (
        <SharePanel boardId={boardId} token={token} onClose={() => setPanel(null)} />
      )}
      <div className="status" role="status">
        {state.me && `${state.me.name} (${state.me.role}) · `}
        {statusText(state)}
      </div>
    </div>
  );
}

const isShape = (tool: Tool): tool is ObjectType => tool !== "select" && tool !== "hand";

function statusText({ connection, saved, onDevice }: SyncState): string {
  if (connection === "denied") return "You do not have access to this board";
  if (connection === "online") return saved ? "Saved" : "Syncing…";
  const where = connection === "connecting" ? "Connecting…" : "Offline";
  if (saved) return where;
  return onDevice ? `${where} · Your changes are kept on this device` : `${where} · Keep this tab open to keep your changes`;
}

function Canvas({ client, editor }: Pick<Session, "client" | "editor">) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastCursor = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    let frame = 0;
    // However many changes arrive, the board is drawn at most once per frame.
    const redraw = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const { clientWidth, clientHeight } = canvas;
        const ratio = window.devicePixelRatio || 1;
        const width = Math.round(clientWidth * ratio);
        const height = Math.round(clientHeight * ratio);
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        render(ctx, editor, otherCursors(client), clientWidth, clientHeight, ratio);
      });
    };
    // Added by hand because React's wheel listener cannot stop the page from zooming.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      editor.wheel(positionOf(e, canvas), e.deltaX, e.deltaY, e.ctrlKey || e.metaKey);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    const resized = new ResizeObserver(redraw);
    resized.observe(canvas);
    const stop = editor.subscribe(redraw);
    client.awareness.on("change", redraw);
    redraw();
    return () => {
      cancelAnimationFrame(frame);
      canvas.removeEventListener("wheel", onWheel);
      resized.disconnect();
      stop();
      client.awareness.off("change", redraw);
    };
  }, [client, editor]);

  const shareCursor = (screen: Point | null) => {
    const now = performance.now();
    if (screen && now - lastCursor.current < CURSOR_INTERVAL_MS) return;
    lastCursor.current = now;
    client.awareness.setLocalState(
      screen && { name: client.state.me?.name ?? "Guest", cursor: toBoard(editor.camera, screen) },
    );
  };

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={`Board with ${editor.ordered.length} objects`}
      style={{ cursor: isShape(editor.tool) ? "crosshair" : editor.tool === "hand" ? "grab" : "default" }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        editor.pointerDown(positionOf(e.nativeEvent, e.currentTarget));
      }}
      onPointerMove={(e) => {
        const screen = positionOf(e.nativeEvent, e.currentTarget);
        editor.pointerMove(screen);
        shareCursor(screen);
      }}
      onPointerUp={() => editor.pointerUp()}
      onPointerCancel={() => editor.pointerUp()}
      onPointerLeave={() => shareCursor(null)}
      onDoubleClick={(e) => editor.doubleClick(positionOf(e.nativeEvent, e.currentTarget))}
    />
  );
}

function positionOf(e: MouseEvent, element: Element): Point {
  const box = element.getBoundingClientRect();
  return { x: e.clientX - box.left, y: e.clientY - box.top };
}

function otherCursors({ awareness, doc }: BoardClient): Cursor[] {
  const cursors: Cursor[] = [];
  for (const [id, state] of awareness.getStates()) {
    const { name, cursor } = state as { name?: unknown; cursor?: Partial<Point> };
    // This comes from other people's browsers, so check it before use.
    if (id === doc.clientID || !Number.isFinite(cursor?.x) || !Number.isFinite(cursor?.y)) continue;
    cursors.push({
      id,
      x: cursor!.x!,
      y: cursor!.y!,
      name: String(name ?? "Guest").slice(0, 40),
      color: CURSOR_COLORS[id % CURSOR_COLORS.length]!,
    });
  }
  return cursors;
}

/** A real text box placed over the object, so typing, paste and IMEs just work. */
function TextBox({ editor }: { editor: BoardEditor }) {
  const object = editor.editingId ? editor.lookup(editor.editingId) : undefined;
  const focus = useCallback((element: HTMLTextAreaElement | null) => {
    element?.focus();
    element?.select();
  }, []);
  if (!object) return null;
  const { zoom } = editor.camera;
  const { x, y } = toScreen(editor.camera, object);
  const style: CSSProperties = {
    transform: `translate(${x}px, ${y}px) scale(${zoom})`,
    width: object.w,
    height: object.h,
    padding: PADDING,
    font: `${FONT_SIZE}px/${LINE_HEIGHT}px system-ui, sans-serif`,
    textAlign: object.type === "rect" || object.type === "ellipse" ? "center" : "left",
  };
  return (
    <textarea
      ref={focus}
      className="textbox"
      aria-label="Text"
      style={style}
      value={object.text}
      onChange={(e) => editor.setText(object.id, e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape") editor.stopEditing();
      }}
    />
  );
}

function useKeyboard(editor: BoardEditor): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Typing a prompt is not editing the board.
      if (e.target instanceof Element && e.target.closest(".side-panel")) return;
      const command = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const undo = command && key === "z" && !e.shiftKey;
      const redo = command && (key === "y" || (key === "z" && e.shiftKey));
      if (undo || redo) {
        // Also while typing: the browser's own undo would not know about the board.
        e.preventDefault();
        if (undo) editor.undo();
        else editor.redo();
        return;
      }
      if (e.target instanceof HTMLTextAreaElement) return;
      if (key === "delete" || key === "backspace") {
        e.preventDefault();
        editor.deleteSelected();
      } else if (key === "escape") {
        editor.setTool("select");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editor]);
}

interface Job {
  job_id: string;
  status: JobStatus;
  error: string | null;
  result: { bounds: Rect } | null;
}

/** Asks the AI for a diagram, follows the job, and lists what the AI has done here. */
function AiPanel({
  boardId,
  token,
  editor,
  onClose,
}: {
  boardId: string;
  token: string;
  editor: BoardEditor;
  onClose: () => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const running = job !== null && job.status !== "done" && job.status !== "failed";

  async function generate(e: FormEvent) {
    e.preventDefault();
    setProblem(null);
    const response = await fetch(`/api/boards/${boardId}/ai/diagram`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt }),
    }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as (Job & { error?: string }) | null;
    if (!response?.ok || !body) {
      setJob(null);
      setProblem(body?.error ?? "Could not reach the server. Try again.");
      return;
    }
    setJob(body);
  }

  useEffect(() => {
    if (!job || job.status === "done" || job.status === "failed") return;
    let stopped = false;
    const timer = setTimeout(async () => {
      const response = await fetch(`/api/boards/${boardId}/ai/jobs/${job.job_id}`, {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
      }).catch(() => null);
      // On a network error, a copy of the same job makes this effect ask again.
      const next = response?.ok ? ((await response.json()) as Job) : { ...job };
      if (stopped) return;
      setJob(next);
      if (next.status === "done" && next.result) {
        // Extra room above for the frame's title and the toolbar.
        const { x, y, w, h } = next.result.bounds;
        editor.showArea({ x, y: y - TITLE_ROOM, w, h: h + TITLE_ROOM }, window.innerWidth, window.innerHeight);
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [job, boardId, token, editor]);

  const status = problem ?? (job && (job.status === "failed" ? `Failed: ${job.error}` : JOB_LABELS[job.status]));
  return (
    <aside className="side-panel" aria-label="AI">
      <div className="panel-header">
        <h2>AI diagram</h2>
        <button type="button" aria-label="Close the AI panel" onClick={onClose}>
          ×
        </button>
      </div>
      {editor.canEdit && (
        <form onSubmit={generate}>
          <textarea
            aria-label="Describe a diagram"
            placeholder="For example: the architecture of a URL shortener"
            maxLength={1000}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button type="submit" className="primary" disabled={running || prompt.trim().length < 3}>
            Generate
          </button>
        </form>
      )}
      {status && (
        <p className="ai-status" aria-live="polite">
          {status}
        </p>
      )}
      <h3>AI edits</h3>
      {editor.aiRuns.length === 0 ? (
        <p className="muted">Nothing yet.</p>
      ) : (
        <ul>
          {editor.aiRuns.map((run) => (
            <li key={run.id}>
              <span className="ai-prompt">{run.prompt}</span>
              <small>
                {run.by}
                {run.undone && " · undone"}
              </small>
              {!run.undone && (
                <button type="button" disabled={!editor.canEdit} onClick={() => editor.undoAiRun(run.id)}>
                  Undo AI edit
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
