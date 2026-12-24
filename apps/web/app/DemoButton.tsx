"use client";

import { ROLES } from "@mirro/shared";
import { useState } from "react";

type EvalSession = Record<string, string>;

/** Makes a test board and gives one link per role. Open them in different windows. */
export function DemoButton() {
  const [session, setSession] = useState<EvalSession | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");

  async function create() {
    setState("loading");
    try {
      const response = await fetch("/api/eval/session", { method: "POST" });
      if (!response.ok) throw new Error(`Status ${response.status}`);
      setSession((await response.json()) as EvalSession);
      setState("idle");
    } catch {
      setState("failed");
    }
  }

  return (
    <>
      <button type="button" onClick={create} disabled={state === "loading"}>
        {state === "loading" ? "Creating…" : "Create a demo board"}
      </button>
      {state === "failed" && <p role="alert">The board could not be created. Try again.</p>}
      {session && (
        <ul>
          {ROLES.map((role) => (
            <li key={role}>
              <a
                href={`/board/${session.board_id}?token=${session[`${role}_token`]}`}
                target="_blank"
                rel="noreferrer"
              >
                Open as {role}
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
