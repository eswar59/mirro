"use client";

import { MIN_PASSWORD_LENGTH } from "@mirro/shared";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { send } from "./request";

export function AuthForm({ mode, next }: { mode: "login" | "signup"; next: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = Object.fromEntries(new FormData(e.currentTarget));
    const result = await send(`/api/auth/${mode}`, "POST", form);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    router.push(next);
    router.refresh();
  }

  const signup = mode === "signup";
  return (
    <form className="form" onSubmit={submit}>
      {signup && (
        <label>
          Name
          <input name="name" required maxLength={80} autoComplete="name" />
        </label>
      )}
      <label>
        Email
        <input name="email" type="email" required autoComplete="email" />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          required
          minLength={signup ? MIN_PASSWORD_LENGTH : 1}
          autoComplete={signup ? "new-password" : "current-password"}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className="primary" disabled={busy}>
        {signup ? "Create account" : "Log in"}
      </button>
    </form>
  );
}
