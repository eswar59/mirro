"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { send } from "./request";

/** One text field and a button: "New board", "New workspace". */
export function CreateForm({
  url,
  field,
  label,
  button,
  openPrefix,
}: {
  url: string;
  field: "title" | "name";
  label: string;
  button: string;
  /** If set, opens the new item at openPrefix + its id (for boards). */
  openPrefix?: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const result = await send<Record<string, string>>(url, "POST", { [field]: value });
    if (!result.ok) return setError(result.error);
    setValue("");
    setError(null);
    const id = result.data.board_id;
    if (openPrefix && id) router.push(`${openPrefix}${id}`);
    else router.refresh();
  }

  return (
    <form className="inline-form" onSubmit={submit}>
      <input aria-label={label} placeholder={label} value={value} onChange={(e) => setValue(e.target.value)} required />
      <button type="submit">{button}</button>
      {error && <span role="alert">{error}</span>}
    </form>
  );
}
