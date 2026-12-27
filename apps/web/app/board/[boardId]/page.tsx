import { connection } from "next/server";
import { Board } from "../../../src/canvas/Board";
import { accounts, api, settings } from "../../../src/server/context";
import { currentUser } from "../../../src/server/pages";

export default async function BoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ boardId: string }>;
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  await connection();
  const { boardId } = await params;
  const { token: linkToken } = await searchParams;
  const user = await currentUser();
  // A short-lived token for the WebSocket. The session cookie itself stays HttpOnly.
  const sessionToken = user ? await accounts().connectToken(user.userId) : null;
  // The board itself, so the browser can draw it before its WebSocket is open.
  const initialState = await api().boardState(typeof linkToken === "string" ? linkToken : sessionToken, boardId);
  return (
    <Board boardId={boardId} syncUrl={settings().SYNC_WS_URL} sessionToken={sessionToken} initialState={initialState} />
  );
}
