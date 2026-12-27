"use client";

import { type JobKind, type JobStatus, MIN_CLUSTER_NOTES, type ObjectType, can } from "@mirro/shared";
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
import { CommentMarkers, CommentsPanel, type Inbox, InboxPanel, type Thread, useFetched } from "./Comments";
import { BoardEditor, COLORS, type Tool } from "./editor";
import { type ExportFormat, download, exportBoard } from "./export";
import { HistoryPanel, type Version, previewEditor, versionLabel } from "./History";
import { send } from "../accounts/request";
import { when } from "./format";
import { SharePanel } from "./SharePanel";
import { type Point, type Rect, toBoard, toScreen } from "./geometry";
import { type Cursor, FONT_SIZE, LINE_HEIGHT, PADDING, render } from "./render";
import { TEMPLATES, type TemplateName } from "./templates";

const TOOLS: { tool: Tool; label: string; key: string }[] = [
  { tool: "select", label: "Select", key: "v" },
  { tool: "hand", label: "Hand", key: "h" },
  { tool: "sticky", label: "Sticky", key: "s" },
  { tool: "rect", label: "Rectangle", key: "r" },
  { tool: "ellipse", label: "Ellipse", key: "o" },
  { tool: "text", label: "Text", key: "t" },
  { tool: "connector", label: "Connector", key: "l" },
  { tool: "frame", label: "Frame", key: "f" },
];
const CURSOR_COLORS = ["#e03131", "#2f9e44", "#1971c2", "#9c36b5", "#e8590c", "#0c8599"];
const CURSOR_INTERVAL_MS = 40;
const POLL_MS = 1000;
const TITLE_ROOM = 60;
/** The side panel (300 px) and its margins. */
const PANEL_ROOM = 340;
const JOB_LABELS: Record<JobKind, Record<Exclude<JobStatus, "failed">, string>> = {
  diagram: {
    queued: "Waiting for the AI…",
    generating: "The AI is drawing…",
    applying: "Placing the diagram…",
    done: "Done. The diagram is on the board.",
  },
  cluster: {
    queued: "Waiting for the AI…",
    generating: "The AI is sorting the notes…",
    applying: "Moving the notes into themes…",
    done: "Done. The notes are grouped into themes.",
  },
  summary: {
    queued: "Waiting for the AI…",
    generating: "The AI is reading the board…",
    applying: "Placing the summary…",
    done: "Done. The summary is on the board.",
  },
  critique: {
    queued: "Waiting for the AI…",
    generating: "The AI is reviewing the design…",
    applying: "Leaving comments…",
    done: "Done. The AI left its review as comments.",
  },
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
  initialState,
}: {
  boardId: string;
  syncUrl: string;
  /** From the login cookie, when the visitor is logged in. A ?token= link wins over it. */
  sessionToken: string | null;
  /** The board as the server had it when the page was made (base64), or null. */
  initialState: string | null;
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
    if (initialState) client.seed(Uint8Array.from(atob(initialState), (c) => c.charCodeAt(0)));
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
  }, [boardId, syncUrl, sessionToken, initialState, generation]);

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
  const [panel, setPanel] = useState<Panel | null>(null);
  const toggle = (name: Panel) => setPanel(panel === name ? null : name);
  const canManage = state.me !== null && can(state.me.role, "manage");
  const canComment = state.connection !== "denied" && state.me !== null && can(state.me.role, "comment");
  const threads = useFetched<{ threads: Thread[] }>(`/api/boards/${boardId}/comments`, token, state.commentsVersion);
  const inbox = useFetched<Inbox>("/api/notifications", token, state.notificationsVersion);
  const unread = inbox.data?.unread ?? 0;
  const [focus, setFocus] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ version: Version; editor: BoardEditor } | null>(null);
  const [restored, setRestored] = useState<{ text: string; backupId?: string } | null>(null);
  const [restores, setRestores] = useState(0);
  // While previewing, the canvas and the keys work on the old version, which cannot be edited.
  const shown = preview?.editor ?? editor;
  useKeyboard(shown);
  useEffect(() => () => preview?.editor.destroy(), [preview]);
  const viewWidth = () => Math.max(320, window.innerWidth - PANEL_ROOM);

  async function openPreview(version: Version) {
    const result = await send<{ objects: unknown[] }>(`/api/boards/${boardId}/versions/${version.id}`, "GET", undefined, token);
    if (!result.ok) return setRestored({ text: result.error });
    setPreview({ version, editor: previewEditor(result.data.objects, viewWidth(), window.innerHeight) });
  }

  /** Restores a version for everyone. The server keeps the board as it was, so this can be undone. */
  async function restore(versionId: string, done: string, undoable: boolean) {
    const result = await send<{ backup_id: string }>(
      `/api/boards/${boardId}/versions/${versionId}/restore`,
      "POST",
      {},
      token,
    );
    if (!result.ok) return setRestored({ text: result.error });
    setPreview(null);
    setRestores((n) => n + 1);
    setRestored({ text: done, backupId: undoable ? result.data.backup_id : undefined });
  }

  function insertTemplate(name: TemplateName) {
    const area = editor.insertTemplate(TEMPLATES[name].objects);
    if (area) editor.showArea({ ...area, y: area.y - TITLE_ROOM, h: area.h + TITLE_ROOM }, viewWidth(), window.innerHeight);
  }

  async function exportAs(format: ExportFormat) {
    try {
      download(await exportBoard(format, editor.ordered, editor.lookup), `mirro-board.${format}`);
    } catch (error) {
      setRestored({ text: `Export failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  /** Selects the object and moves the camera to it, in the space left of the panel. */
  const show = (objectId: string) => {
    const object = editor.lookup(objectId);
    if (!object) return;
    editor.select([object.id]);
    editor.showArea(object, Math.max(320, window.innerWidth - PANEL_ROOM), window.innerHeight);
  };
  const openThread = (threadId: string, objectId: string) => {
    setFocus(threadId);
    setPanel("comments");
    show(objectId);
  };

  if (state.connection === "denied") return <Denied boardId={boardId} reason={state.deniedReason} />;

  return (
    <div className="board">
      <Canvas client={preview ? undefined : client} editor={shown} />
      {!preview && (
        <>
          <CommentMarkers
            threads={threads.data?.threads ?? []}
            editor={editor}
            onOpen={(thread) => openThread(thread.id, thread.object_id)}
          />
          <TextBox key={editor.editingId} editor={editor} />
        </>
      )}
      {restored && (
        <div className="notice" role="status">
          <span>{restored.text}</span>
          {restored.backupId && editor.canEdit && (
            <button
              type="button"
              onClick={() => void restore(restored.backupId!, "The restore was undone.", false)}
            >
              Undo restore
            </button>
          )}
          <button type="button" onClick={() => setRestored(null)}>
            OK
          </button>
        </div>
      )}
      {notice && (
        <div className="notice" role="alert">
          <span>{notice}</span>
          <button type="button" onClick={onDismiss}>
            OK
          </button>
        </div>
      )}
      {preview ? (
        <div className="toolbar preview-bar" role="toolbar" aria-label="Preview">
          <span>
            Previewing {versionLabel(preview.version)} · {when(preview.version.created_at)}
          </span>
          {editor.canEdit && (
            <button
              type="button"
              className="primary"
              onClick={() =>
                void restore(
                  preview.version.id,
                  `Restored ${versionLabel(preview.version)}. Everyone on the board sees it now.`,
                  true,
                )
              }
            >
              Restore this version
            </button>
          )}
          <button type="button" onClick={() => setPreview(null)}>
            Back to the live board
          </button>
        </div>
      ) : (
        <div className="toolbar" role="toolbar" aria-label="Tools">
          {TOOLS.map(({ tool, label, key }) => (
            <button
              key={tool}
              type="button"
              title={`${label} (${key.toUpperCase()})`}
              aria-pressed={editor.tool === tool}
              disabled={!editor.canEdit && isShape(tool)}
              onClick={() => editor.setTool(tool)}
            >
              {label}
            </button>
          ))}
          <Menu
            label="Templates"
            disabled={!editor.canEdit}
            items={(Object.keys(TEMPLATES) as TemplateName[]).map((name) => ({
              label: TEMPLATES[name].label,
              onSelect: () => insertTemplate(name),
            }))}
          />
          <span className="divider" />
          <button type="button" title="Undo (Ctrl+Z)" disabled={!editor.canEdit} onClick={() => editor.undo()}>
            Undo
          </button>
          <button type="button" title="Redo (Ctrl+Y)" disabled={!editor.canEdit} onClick={() => editor.redo()}>
            Redo
          </button>
          <button
            type="button"
            title="Delete (Del)"
            disabled={!editor.canEdit || editor.selectedIds.size === 0}
            onClick={() => editor.deleteSelected()}
          >
            Delete
          </button>
          <span className="divider" />
          <button type="button" aria-pressed={panel === "ai"} onClick={() => toggle("ai")}>
            AI
          </button>
          <button type="button" aria-pressed={panel === "comments"} onClick={() => toggle("comments")}>
            Comments
          </button>
          <button
            type="button"
            aria-pressed={panel === "inbox"}
            aria-label={unread > 0 ? `Inbox, ${unread} unread` : "Inbox"}
            onClick={() => toggle("inbox")}
          >
            Inbox
            {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
          </button>
          <button type="button" aria-pressed={panel === "history"} onClick={() => toggle("history")}>
            History
          </button>
          <Menu
            label="Export"
            disabled={editor.ordered.length === 0}
            items={(["png", "svg", "pdf"] as const).map((format) => ({
              label: format.toUpperCase(),
              onSelect: () => void exportAs(format),
            }))}
          />
          {canManage && (
            <button type="button" aria-pressed={panel === "share"} onClick={() => toggle("share")}>
              Share
            </button>
          )}
        </div>
      )}
      {!preview && editor.canEdit && editor.selectedIds.size > 0 && <SelectionBar editor={editor} />}
      {panel === "history" && (
        <HistoryPanel
          boardId={boardId}
          token={token}
          canEdit={editor.canEdit}
          previewing={preview?.version.id ?? null}
          refresh={restores}
          onPreview={(version) => void openPreview(version)}
          onClose={() => {
            setPanel(null);
            setPreview(null);
          }}
        />
      )}
      {panel === "ai" && (
        <AiPanel
          boardId={boardId}
          token={token}
          editor={editor}
          canComment={canComment}
          onShowComments={() => setPanel("comments")}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "comments" && (
        <CommentsPanel
          boardId={boardId}
          token={token}
          editor={editor}
          threads={threads.data?.threads ?? []}
          meId={state.me?.userId ?? null}
          canComment={canComment}
          focus={focus}
          onShow={show}
          onChanged={threads.reload}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "inbox" && (
        <InboxPanel
          boardId={boardId}
          token={token}
          inbox={inbox.data}
          onOpen={(n) => openThread(n.thread_id, n.object_id)}
          onChanged={inbox.reload}
          onClose={() => setPanel(null)}
        />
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

type Panel = "ai" | "share" | "comments" | "inbox" | "history";

/** A toolbar button that opens a short list of choices. */
function Menu({ label, items, disabled }: { label: string; items: { label: string; onSelect: () => void }[]; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="menu" ref={root}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <div className="menu-list" role="menu" aria-label={label}>
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const isShape = (tool: Tool): tool is ObjectType => tool !== "select" && tool !== "hand";

/** Colour and layer order for what is selected. */
function SelectionBar({ editor }: { editor: BoardEditor }) {
  const count = editor.selectedIds.size;
  return (
    <div className="selection-bar" role="toolbar" aria-label="Selection">
      <span className="muted">{count === 1 ? "1 object" : `${count} objects`}</span>
      {COLORS.map(({ name, value }) => (
        <button
          key={value}
          type="button"
          className="swatch"
          aria-label={`Colour: ${name}`}
          title={name}
          style={{ background: value }}
          onClick={() => editor.setColor(value)}
        />
      ))}
      <span className="divider" />
      <button type="button" title="Bring to front (Ctrl+])" onClick={() => editor.bringToFront()}>
        Front
      </button>
      <button type="button" title="Send to back (Ctrl+[)" onClick={() => editor.sendToBack()}>
        Back
      </button>
      <button type="button" title="Duplicate (Ctrl+D)" onClick={() => editor.duplicate()}>
        Duplicate
      </button>
    </div>
  );
}

function Denied({ boardId, reason }: { boardId: string; reason: string | null }) {
  const next = encodeURIComponent(`/board/${boardId}`);
  return (
    <main className="message" role="alert">
      <h1>You cannot open this board</h1>
      <p>{reason ?? "You do not have access to this board."}</p>
      <p>
        <a href={`/login?next=${next}`}>Log in with another account</a> · <a href="/boards">Your boards</a>
      </p>
    </main>
  );
}

function statusText({ connection, saved, onDevice }: SyncState): string {
  if (connection === "online") return saved ? "Saved" : "Syncing…";
  const where = connection === "connecting" ? "Connecting…" : "Offline";
  if (saved) return where;
  return onDevice ? `${where} · Your changes are kept on this device` : `${where} · Keep this tab open to keep your changes`;
}

/** Without a client (a preview), there are no cursors to show or share. */
function Canvas({ client, editor }: { client?: BoardClient; editor: BoardEditor }) {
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
        render(ctx, editor, client ? otherCursors(client) : [], clientWidth, clientHeight, ratio);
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
    client?.awareness.on("change", redraw);
    redraw();
    return () => {
      cancelAnimationFrame(frame);
      canvas.removeEventListener("wheel", onWheel);
      resized.disconnect();
      stop();
      client?.awareness.off("change", redraw);
    };
  }, [client, editor]);

  const shareCursor = (screen: Point | null) => {
    if (!client) return;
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
        editor.pointerDown(positionOf(e.nativeEvent, e.currentTarget), { add: e.shiftKey });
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

/** Keys typed into a field are text, not board commands. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

const TOOL_KEYS = new Map(TOOLS.map(({ tool, key }) => [key, tool]));
const NUDGE: Record<string, [number, number]> = {
  arrowleft: [-1, 0],
  arrowright: [1, 0],
  arrowup: [0, -1],
  arrowdown: [0, 1],
};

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
      if (isTyping(e.target)) return;
      const done = () => e.preventDefault();
      if (command) {
        if (key === "a") editor.selectAll();
        else if (key === "d") editor.duplicate();
        else if (key === "]") editor.bringToFront();
        else if (key === "[") editor.sendToBack();
        else return;
        return done();
      }
      if (e.altKey) return;
      const nudge = NUDGE[key];
      if (nudge) {
        const step = e.shiftKey ? 10 : 1;
        editor.nudge(nudge[0] * step, nudge[1] * step);
        return done();
      }
      if (key === "delete" || key === "backspace") {
        editor.deleteSelected();
        return done();
      }
      if (key === "escape") {
        editor.setTool("select");
        editor.clearSelection();
        return;
      }
      if (key === "enter" && editor.selectedId) {
        editor.startEditing(editor.selectedId);
        return done();
      }
      const tool = TOOL_KEYS.get(key);
      if (tool && !e.shiftKey) editor.setTool(tool);
    };
    // The browser fires these for Ctrl+C, Ctrl+X and Ctrl+V, with access to the system clipboard.
    const onCopy = (e: ClipboardEvent) => {
      if (isTyping(e.target)) return;
      const text = editor.copy();
      if (!text) return;
      e.preventDefault();
      e.clipboardData?.setData("text/plain", text);
    };
    const onCut = (e: ClipboardEvent) => {
      if (isTyping(e.target)) return;
      const text = editor.cut();
      if (!text) return;
      e.preventDefault();
      e.clipboardData?.setData("text/plain", text);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isTyping(e.target)) return;
      e.preventDefault();
      editor.paste(e.clipboardData?.getData("text/plain"), { x: window.innerWidth / 2, y: window.innerHeight / 2 });
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    };
  }, [editor]);
}

interface Job {
  job_id: string;
  kind: JobKind;
  status: JobStatus;
  error: string | null;
  result: { bounds: Rect; objectIds: string[]; message?: string } | null;
}

/** Starts AI jobs (a diagram, grouping notes), follows them, and lists what the AI has done here. */
function AiPanel({
  boardId,
  token,
  editor,
  canComment,
  onShowComments,
  onClose,
}: {
  boardId: string;
  token: string;
  editor: BoardEditor;
  canComment: boolean;
  onShowComments: () => void;
  onClose: () => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [focus, setFocus] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const running = job !== null && job.status !== "done" && job.status !== "failed";
  const notes = editor.selection.filter((o) => o.type === "sticky");

  async function start(kind: JobKind, input: object) {
    setProblem(null);
    const response = await fetch(`/api/boards/${boardId}/ai/${kind}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(input),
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
        // The panel covers the right side: show the result in the space left of it.
        const width = Math.max(320, window.innerWidth - PANEL_ROOM);
        editor.showArea({ x, y: y - TITLE_ROOM, w, h: h + TITLE_ROOM }, width, window.innerHeight);
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [job, boardId, token, editor]);

  const status =
    problem ?? (job && (job.status === "failed" ? `Failed: ${job.error}` : JOB_LABELS[job.kind][job.status]));
  return (
    <aside className="side-panel" aria-label="AI">
      <div className="panel-header">
        <h2>AI</h2>
        <button type="button" aria-label="Close the AI panel" onClick={onClose}>
          ×
        </button>
      </div>
      {editor.canEdit && (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void start("diagram", { prompt });
          }}
        >
          <h3>Diagram from a description</h3>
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
      {editor.canEdit && (
        <section className="ai-section">
          <h3>Group sticky notes</h3>
          {notes.length >= MIN_CLUSTER_NOTES ? (
            <p className="muted">{notes.length} sticky notes selected.</p>
          ) : (
            <p className="muted">Select two or more sticky notes on the board: drag a box around them, or Shift+click.</p>
          )}
          <button
            type="button"
            className="primary"
            disabled={running || notes.length < MIN_CLUSTER_NOTES}
            onClick={() => void start("cluster", { note_ids: notes.map((n) => n.id) })}
          >
            Group into themes
          </button>
        </section>
      )}
      {editor.canEdit && (
        <section className="ai-section">
          <h3>Summarize the board</h3>
          <p className="muted">A short summary and action items, placed beside your work.</p>
          <button type="button" className="primary" disabled={running} onClick={() => void start("summary", {})}>
            Summarize
          </button>
        </section>
      )}
      {canComment && (
        <form
          className="ai-section"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void start("critique", { focus });
          }}
        >
          <h3>Review the design</h3>
          <p className="muted">The AI looks for risks and gaps in the system design and leaves them as comments.</p>
          <input
            aria-label="What should the review focus on?"
            placeholder="Focus (optional): security, scaling…"
            maxLength={500}
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
          />
          <button type="submit" className="primary" disabled={running}>
            Review
          </button>
        </form>
      )}
      {status && (
        <p className="ai-status" aria-live="polite">
          {status}
        </p>
      )}
      {job?.kind === "critique" && job.status === "done" && job.result && (
        <div className="ai-review">
          {job.result.message && <p>{job.result.message}</p>}
          <p className="muted">
            {job.result.objectIds.length === 0
              ? "No comments were needed."
              : `Comments on ${job.result.objectIds.length} ${job.result.objectIds.length === 1 ? "item" : "items"}.`}
          </p>
          {job.result.objectIds.length > 0 && (
            <button type="button" onClick={onShowComments}>
              Open comments
            </button>
          )}
        </div>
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
