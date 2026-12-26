"use client";

import { useEffect } from "react";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <main className="message" role="alert">
      <h1>Something went wrong</h1>
      <p>The page could not be shown. Your boards are safe: their changes are saved on the server.</p>
      <p>
        <button type="button" onClick={() => retry()}>
          Try again
        </button>{" "}
        <a href="/boards">Go to your boards</a>
      </p>
    </main>
  );
}
