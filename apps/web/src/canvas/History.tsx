"use client";

import { type VersionKind, loadObjects } from "@mirro/shared";
import { type FormEvent, useEffect, useState } from "react";
import * as Y from "yjs";
import { send } from "../accounts/request";
import { useFetched } from "./Comments";
import { BoardEditor } from "./editor";
import { when } from "./format";
import { boundsOf, unionOf } from "./geometry";

const REFRESH_MS = 5_000;

export interface Version {
  id: string;
  kind: VersionKind;
  name: string | null;
  object_count: number;
  created_at: string;
  created_by: string | null;
}

export function versionLabel(version: Version): string {
  if (version.kind === "auto") return "Automatic version";
  return version.kind === "named" ? `“${version.name}”` : (version.name ?? "Before a restore");
}

/** A read-only editor holding a version's objects, with the camera on all of them. */
export function previewEditor(objects: unknown[], width: number, height: number): BoardEditor {
  const doc = new Y.Doc();
  loadObjects(doc, objects);
  const editor = new BoardEditor(doc);
  const area = unionOf(editor.ordered.map((o) => boundsOf(o, editor.lookup)));
  if (area) editor.showArea(area, width, height);
  return editor;
}

export function HistoryPanel({
  boardId,
  token,
  canEdit,
  previewing,
  refresh,
  onPreview,
  onClose,
}: {
  boardId: string;
  token: string;
  canEdit: boolean;
  /** The version shown on the canvas, if any. */
  previewing: string | null;
  /** Goes up after a restore, which adds a backup version. */
  refresh: number;
  onPreview: (version: Version) => void;
  onClose: () => void;
}) {
  const [tick, setTick] = useState(0);
  const { data, error: loadError } = useFetched<{ versions: Version[] }>(
    `/api/boards/${boardId}/versions`,
    token,
    tick + refresh,
  );
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Automatic versions are made by the server while people edit, so the list is refreshed while open.
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    const result = await send(`/api/boards/${boardId}/versions`, "POST", { name }, token);
    if (!result.ok) return setError(result.error);
    setError(null);
    setName("");
    setTick((n) => n + 1);
  }

  const versions = data?.versions ?? [];
  return (
    <aside className="side-panel" aria-label="History">
      <div className="panel-header">
        <h2>History</h2>
        <button type="button" aria-label="Close the history panel" onClick={onClose}>
          ×
        </button>
      </div>
      {canEdit && (
        <form onSubmit={save} className="inline-form">
          <input
            aria-label="Version name"
            placeholder="Name this version"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="primary" disabled={!name.trim()}>
            Save version
          </button>
        </form>
      )}
      {(error ?? loadError) && <p role="alert">{error ?? loadError}</p>}
      <p className="muted">
        An automatic version is kept when someone edits after a quiet 10 minutes. Preview a version to look at it;
        {canEdit ? " restoring it is one edit that everyone sees, and it can be undone." : " editors can restore it."}
      </p>
      {versions.length === 0 ? (
        <p className="muted">No versions yet.</p>
      ) : (
        <ul>
          {versions.map((version) => (
            <li key={version.id} className={version.id === previewing ? "current" : undefined}>
              <span>{versionLabel(version)}</span>
              <small>
                {when(version.created_at)}
                {version.created_by && ` · ${version.created_by}`} · {version.object_count}{" "}
                {version.object_count === 1 ? "object" : "objects"}
              </small>
              <button type="button" aria-pressed={version.id === previewing} onClick={() => onPreview(version)}>
                Preview
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
