"use client";

import { MAX_COMMENT_LENGTH, type BoardObject, type NotificationKind, type Role } from "@mirro/shared";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { send } from "../accounts/request";
import type { BoardEditor } from "./editor";
import { toScreen } from "./geometry";

export interface Comment {
  id: string;
  author_id: string | null;
  author: string;
  body: string;
  mentions: string[];
  created_at: string;
}

export interface Thread {
  id: string;
  object_id: string;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  comments: Comment[];
}

interface Person {
  id: string;
  name: string;
  role: Role;
}

export interface Notification {
  id: string;
  kind: NotificationKind;
  created_at: string;
  read: boolean;
  board_id: string;
  board_title: string;
  thread_id: string;
  object_id: string;
  actor: string;
  excerpt: string;
}

export interface Inbox {
  unread: number;
  notifications: Notification[];
}

/** GETs the URL, and again whenever `version` goes up. An answer to an older request is ignored. */
export function useFetched<T>(url: string, token: string, version: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let stale = false;
    void send<T>(url, "GET", undefined, token).then((result) => {
      if (stale) return;
      if (result.ok) {
        setData(result.data);
        setError(null);
      } else {
        setError(result.error);
      }
    });
    return () => {
      stale = true;
    };
  }, [url, token, version, again]);
  const reload = useCallback(() => setAgain((n) => n + 1), []);
  return { data, error, reload };
}

const TYPE_NAMES: Record<BoardObject["type"], string> = {
  sticky: "sticky note",
  rect: "rectangle",
  ellipse: "ellipse",
  text: "text",
  connector: "connector",
  frame: "frame",
};

export function objectLabel(object: BoardObject | undefined): string {
  if (!object) return "a deleted object";
  const text = object.text.trim().replace(/\s+/g, " ");
  if (!text) return `a ${TYPE_NAMES[object.type]}`;
  return text.length > 40 ? `“${text.slice(0, 39)}…”` : `“${text}”`;
}

function when(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString()} ${time}`;
}

/** The text with each "@Name" of a mentioned person marked. */
function withMentions(body: string, names: string[]): ReactNode {
  if (names.length === 0) return body;
  const escaped = [...names].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = body.split(new RegExp(`(@(?:${escaped.join("|")}))`, "g"));
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="mention">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

/** A small round button on each object that has open comments. */
export function CommentMarkers({
  threads,
  editor,
  onOpen,
}: {
  threads: Thread[];
  editor: BoardEditor;
  onOpen: (thread: Thread) => void;
}) {
  const byObject = new Map<string, { thread: Thread; count: number }>();
  for (const thread of threads) {
    if (thread.resolved_at) continue;
    const entry = byObject.get(thread.object_id);
    if (entry) entry.count += thread.comments.length;
    else byObject.set(thread.object_id, { thread, count: thread.comments.length });
  }
  return [...byObject].map(([objectId, { thread, count }]) => {
    const object = editor.lookup(objectId);
    if (!object) return null;
    const { x, y } = toScreen(editor.camera, { x: object.x + object.w, y: object.y });
    return (
      <button
        key={objectId}
        type="button"
        className="comment-marker"
        style={{ transform: `translate(${x}px, ${y}px)` }}
        aria-label={`${count} ${count === 1 ? "comment" : "comments"} on ${objectLabel(object)}`}
        onClick={() => onOpen(thread)}
      >
        {count}
      </button>
    );
  });
}

/** A text box for a comment. Typing @ and a few letters offers people to mention. */
function CommentBox({
  people,
  label,
  submitLabel,
  onSubmit,
}: {
  people: Person[];
  label: string;
  submitLabel: string;
  onSubmit: (body: string, mentions: string[]) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const query = /(?:^|\s)@([^\s@]{0,30})$/.exec(text)?.[1];
  const matches =
    query === undefined ? [] : people.filter((p) => p.name.toLowerCase().startsWith(query.toLowerCase())).slice(0, 5);

  function pick(person: Person) {
    setText(text.replace(/@[^\s@]*$/, `@${person.name} `));
    setPicked((list) => (list.some((p) => p.id === person.id) ? list : [...list, person]));
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    // Only people whose @Name is still in the text: deleting the name takes the mention back.
    const mentions = picked.filter((p) => text.includes(`@${p.name}`)).map((p) => p.id);
    const ok = await onSubmit(text, mentions);
    setBusy(false);
    if (ok) {
      setText("");
      setPicked([]);
    }
  }

  return (
    <form onSubmit={submit}>
      <textarea
        aria-label={label}
        placeholder={`${label}. Type @ to mention someone.`}
        maxLength={MAX_COMMENT_LENGTH}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
        }}
      />
      {matches.length > 0 && (
        <ul className="mention-list" aria-label="People to mention">
          {matches.map((person) => (
            <li key={person.id}>
              <button type="button" onClick={() => pick(person)}>
                {person.name} <small>{person.role}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="submit" className="primary" disabled={busy || !text.trim()}>
        {submitLabel}
      </button>
    </form>
  );
}

export function CommentsPanel({
  boardId,
  token,
  editor,
  threads,
  meId,
  canComment,
  focus,
  onShow,
  onChanged,
  onClose,
}: {
  boardId: string;
  token: string;
  editor: BoardEditor;
  threads: Thread[];
  meId: string | null;
  canComment: boolean;
  /** The thread to bring into view. */
  focus: string | null;
  onShow: (objectId: string) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const people = useFetched<{ people: Person[] }>(`/api/boards/${boardId}/people`, token, 0).data?.people ?? [];
  const others = people.filter((p) => p.id !== meId);
  const [showResolved, setShowResolved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/boards/${boardId}/comments`;
  const target = editor.selection.length === 1 ? editor.selection[0] : undefined;

  const focused = threads.find((t) => t.id === focus);
  useEffect(() => {
    if (focus) document.getElementById(`thread-${focus}`)?.scrollIntoView({ block: "nearest" });
  }, [focus, focused]);

  async function run(url: string, method: string, body: unknown): Promise<boolean> {
    const result = await send(url, method, body, token);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    setError(null);
    onChanged();
    return true;
  }

  const names = new Map(people.map((p) => [p.id, p.name]));
  const visible = threads
    .filter((t) => showResolved || !t.resolved_at || t.id === focus)
    .sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)));

  return (
    <aside className="side-panel" aria-label="Comments">
      <div className="panel-header">
        <h2>Comments</h2>
        <button type="button" aria-label="Close the comments panel" onClick={onClose}>
          ×
        </button>
      </div>
      {canComment ? (
        target ? (
          <>
            <p className="muted">On {objectLabel(target)}</p>
            <CommentBox
              people={others}
              label="New comment"
              submitLabel="Comment"
              onSubmit={(body, mentions) => run(base, "POST", { object_id: target.id, body, mentions })}
            />
          </>
        ) : (
          <p className="muted">Select one object on the board to comment on it.</p>
        )
      ) : (
        <p className="muted">You can read comments here. Commenters, editors and owners can write them.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <label className="check">
        <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show
        resolved
      </label>
      {visible.length === 0 && <p className="muted">No comments yet.</p>}
      {visible.map((thread) => (
        <article
          key={thread.id}
          id={`thread-${thread.id}`}
          className={`thread${thread.id === focus ? " focused" : ""}${thread.resolved_at ? " resolved" : ""}`}
          aria-label={`Thread on ${objectLabel(editor.lookup(thread.object_id))}`}
        >
          <button type="button" className="thread-target" onClick={() => onShow(thread.object_id)}>
            {objectLabel(editor.lookup(thread.object_id))}
          </button>
          {thread.comments.map((comment) => (
            <div key={comment.id} className="comment">
              <div>
                <strong>{comment.author}</strong> <small>{when(comment.created_at)}</small>
              </div>
              <p>{withMentions(comment.body, comment.mentions.flatMap((id) => names.get(id) ?? []))}</p>
            </div>
          ))}
          {thread.resolved_at && <small>Resolved by {thread.resolved_by ?? "someone"}</small>}
          {canComment && (
            <>
              <CommentBox
                people={others}
                label="Reply"
                submitLabel="Reply"
                onSubmit={(body, mentions) => run(`${base}/${thread.id}/replies`, "POST", { body, mentions })}
              />
              <button
                type="button"
                className="resolve"
                onClick={() => void run(`${base}/${thread.id}`, "PATCH", { resolved: !thread.resolved_at })}
              >
                {thread.resolved_at ? "Reopen" : "Resolve"}
              </button>
            </>
          )}
        </article>
      ))}
    </aside>
  );
}

const lastActivity = (thread: Thread) => thread.comments.at(-1)?.created_at ?? thread.created_at;

export function InboxPanel({
  boardId,
  token,
  inbox,
  onOpen,
  onChanged,
  onClose,
}: {
  boardId: string;
  token: string;
  inbox: Inbox | null;
  onOpen: (notification: Notification) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);

  async function markRead(ids?: string[]) {
    const result = await send("/api/notifications/read", "POST", ids ? { ids } : { all: true }, token);
    if (!result.ok) return setError(result.error);
    setError(null);
    onChanged();
  }

  function open(notification: Notification) {
    if (!notification.read) void markRead([notification.id]);
    if (notification.board_id === boardId) onOpen(notification);
    else window.location.assign(`/board/${notification.board_id}`);
  }

  const items = inbox?.notifications ?? [];
  return (
    <aside className="side-panel" aria-label="Inbox">
      <div className="panel-header">
        <h2>Inbox</h2>
        <button type="button" aria-label="Close the inbox" onClick={onClose}>
          ×
        </button>
      </div>
      <button type="button" disabled={!inbox?.unread} onClick={() => void markRead()}>
        Mark all as read
      </button>
      {error && <p role="alert">{error}</p>}
      {items.length === 0 ? (
        <p className="muted">Nothing yet. You will see mentions and replies here.</p>
      ) : (
        <ul>
          {items.map((n) => (
            <li key={n.id} className={n.read ? undefined : "unread"}>
              <button type="button" className="inbox-item" onClick={() => open(n)}>
                <span>
                  <strong>{n.actor}</strong> {n.kind === "mention" ? "mentioned you" : "replied in a thread you are in"}
                  {n.board_id !== boardId && ` on ${n.board_title}`}
                </span>
                <span className="excerpt">{n.excerpt}</span>
                <small>{when(n.created_at)}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
