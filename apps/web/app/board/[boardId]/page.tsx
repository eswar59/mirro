import { connection } from "next/server";
import { Board } from "../../../src/canvas/Board";
import { settings } from "../../../src/server/context";

export default async function BoardPage({ params }: { params: Promise<{ boardId: string }> }) {
  await connection();
  const { boardId } = await params;
  return <Board boardId={boardId} syncUrl={settings().SYNC_WS_URL} />;
}
