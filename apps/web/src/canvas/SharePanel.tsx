"use client";

import { LINK_ROLES, type LinkRole } from "@mirro/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { send } from "../accounts/request";

const REFRESH_MS = 5_000;

interface Sharing {
  links: { id: string; role: LinkRole; createdAt: string; createdBy: string | null }[];
  members: { userId: string; name: string; email: string | null; role: LinkRole }[];
}

/** Share links with a role, and the people who joined through them. Owners only. */
export function SharePanel({ boardId, token, onClose }: { boardId: string; token: string; onClose: () => void }) {
  const [sharing, setSharing] = useState<Sharing | null>(null);
  const [role, setRole] = useState<LinkRole>("editor");
  const [newLink, setNewLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/boards/${boardId}`;

  const latest = useRef(0);

  // Answers can arrive out of order (a slow refresh after a revoke). Only the newest request counts.
  const load = useCallback(async () => {
    const request = ++latest.current;
    const result = await send<Sharing>(`${base}/sharing`, "GET", undefined, token);
    if (request !== latest.current) return;
    if (result.ok) setSharing(result.data);
    else setError(result.error);
  }, [base, token]);

  // Refreshed while open, so people who join through a link show up.
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  async function run(url: string, method: string, body?: unknown) {
    const result = await send<{ path?: string }>(url, method, body, token);
    if (!result.ok) return setError(result.error);
    setError(null);
    if (result.data?.path) setNewLink(`${window.location.origin}${result.data.path}`);
    await load();
  }

  return (
    <aside className="side-panel" aria-label="Share">
      <div className="panel-header">
        <h2>Share this board</h2>
        <button type="button" aria-label="Close the share panel" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="inline-form">
        <select aria-label="Role for the link" value={role} onChange={(e) => setRole(e.target.value as LinkRole)}>
          {LINK_ROLES.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <button type="button" className="primary" onClick={() => run(`${base}/share-links`, "POST", { role })}>
          Create link
        </button>
      </div>
      {newLink && (
        <div className="new-link">
          <input aria-label="New share link" readOnly value={newLink} onFocus={(e) => e.target.select()} />
          <button type="button" onClick={() => navigator.clipboard?.writeText(newLink)}>
            Copy
          </button>
          <small>Copy it now: for safety it is not shown again.</small>
        </div>
      )}
      {error && <p role="alert">{error}</p>}

      <h3>Active links</h3>
      {sharing?.links.length ? (
        <ul>
          {sharing.links.map((link) => (
            <li key={link.id}>
              <span>
                {link.role} link
                <small>
                  {" "}
                  by {link.createdBy ?? "someone"}, {new Date(link.createdAt).toLocaleDateString()}
                </small>
              </span>
              <button type="button" onClick={() => run(`${base}/share-links/${link.id}`, "DELETE")}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No active links.</p>
      )}

      <h3>Joined by link</h3>
      {sharing?.members.length ? (
        <ul>
          {sharing.members.map((m) => (
            <li key={m.userId}>
              <span>
                {m.name} <small>{m.email}</small>
              </span>
              <select
                aria-label={`Board role of ${m.name}`}
                value={m.role}
                onChange={(e) => run(`${base}/members/${m.userId}`, "PATCH", { role: e.target.value })}
              >
                {LINK_ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
              <button type="button" onClick={() => run(`${base}/members/${m.userId}`, "DELETE")}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nobody yet.</p>
      )}
    </aside>
  );
}
