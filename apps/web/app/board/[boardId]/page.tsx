import { connection } from "next/server";
import { Board } from "../../../src/canvas/Board";
import { accounts, settings } from "../../../src/server/context";
import { currentUser } from "../../../src/server/pages";

export default async function BoardPage({ params }: { params: Promise<{ boardId: string }> }) {
  await connection();
  const { boardId } = await params;
  const user = await currentUser();
  // A short-lived token for the WebSocket. The session cookie itself stays HttpOnly.
  const sessionToken = user ? await accounts().connectToken(user.userId) : null;
  return <Board boardId={boardId} syncUrl={settings().SYNC_WS_URL} sessionToken={sessionToken} />;
}
