import { findShareLink } from "@mirro/db";
import Link from "next/link";
import { JoinButton } from "../../../src/accounts/JoinButton";
import { db } from "../../../src/server/context";
import { requireUser } from "../../../src/server/pages";

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  await requireUser(`/join/${token}`);
  const link = await findShareLink(db(), token);
  if (!link) {
    return (
      <main className="message">
        <h1>This link does not work any more</h1>
        <p>It may have been revoked. Ask the board owner for a new one.</p>
        <Link href="/boards">Go to your boards</Link>
      </main>
    );
  }
  return (
    <main className="message">
      <h1>Join “{link.boardTitle}”</h1>
      <p>You will be able to {link.role === "editor" ? "edit" : link.role === "commenter" ? "view and comment on" : "view"} this board.</p>
      <JoinButton token={token} label={`Join as ${link.role}`} />
    </main>
  );
}
