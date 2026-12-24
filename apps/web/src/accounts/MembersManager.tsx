"use client";

import { ROLES, type Role } from "@mirro/shared";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { send } from "./request";

interface Member {
  userId: string;
  name: string;
  email: string | null;
  role: Role;
}

export function MembersManager({
  workspaceId,
  me,
  canManage,
  members,
}: {
  workspaceId: string;
  me: string;
  canManage: boolean;
  members: Member[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const base = `/api/workspaces/${workspaceId}/members`;

  async function run(action: Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    const result = await action;
    if (!result.ok) return setError(result.error ?? "Something went wrong");
    setError(null);
    if (after) after();
    else router.refresh();
  }

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    await run(send(base, "POST", data), () => {
      form.reset();
      router.refresh();
    });
  }

  return (
    <>
      <table className="members">
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Role</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.userId}>
              <td>
                {m.name}
                {m.userId === me && " (you)"}
              </td>
              <td>{m.email}</td>
              <td>
                {canManage ? (
                  <select
                    aria-label={`Role of ${m.name}`}
                    value={m.role}
                    onChange={(e) => run(send(`${base}/${m.userId}`, "PATCH", { role: e.target.value }))}
                  >
                    {ROLES.map((role) => (
                      <option key={role}>{role}</option>
                    ))}
                  </select>
                ) : (
                  m.role
                )}
              </td>
              <td>
                {(canManage || m.userId === me) && (
                  <button
                    type="button"
                    onClick={() =>
                      run(
                        send(`${base}/${m.userId}`, "DELETE"),
                        m.userId === me ? () => router.push("/boards") : undefined,
                      )
                    }
                  >
                    {m.userId === me ? "Leave" : "Remove"}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p role="alert">{error}</p>}
      {canManage && (
        <form className="inline-form" onSubmit={invite}>
          <input name="email" type="email" aria-label="Email to invite" placeholder="Email of someone with an account" required />
          <select name="role" aria-label="Role to give" defaultValue="editor">
            {ROLES.map((role) => (
              <option key={role}>{role}</option>
            ))}
          </select>
          <button type="submit">Invite</button>
        </form>
      )}
    </>
  );
}
