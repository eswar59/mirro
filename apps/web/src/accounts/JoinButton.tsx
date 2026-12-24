"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { send } from "./request";

export function JoinButton({ token, label }: { token: string; label: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="primary"
        onClick={async () => {
          const result = await send<{ board_id: string }>("/api/share-links/redeem", "POST", { token });
          if (result.ok) router.push(`/board/${result.data.board_id}`);
          else setError(result.error);
        }}
      >
        {label}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
