"use client";

import { clearLocalBoards } from "@mirro/sync-client";
import { useRouter } from "next/navigation";
import { send } from "./request";

export function LogoutButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={async () => {
        await send("/api/auth/logout", "POST");
        await clearLocalBoards();
        router.push("/");
        router.refresh();
      }}
    >
      Log out
    </button>
  );
}
