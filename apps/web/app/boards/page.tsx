import { listBoards, listWorkspaces } from "@mirro/db";
import { can } from "@mirro/shared";
import Link from "next/link";
import { CreateForm } from "../../src/accounts/CreateForm";
import { LogoutButton } from "../../src/accounts/LogoutButton";
import { db } from "../../src/server/context";
import { requireUser } from "../../src/server/pages";

export default async function BoardsPage() {
  const user = await requireUser("/boards");
  const [workspaces, boards] = await Promise.all([listWorkspaces(db(), user.userId), listBoards(db(), user.userId)]);
  const mine = new Set(workspaces.map((w) => w.id));
  const shared = boards.filter((b) => !mine.has(b.workspaceId));

  return (
    <main className="page">
      <header className="page-header">
        <h1>Your boards</h1>
        <span>{user.name}</span>
        <LogoutButton />
      </header>
      {workspaces.map((workspace) => (
        <section key={workspace.id} className="workspace">
          <h2>
            {workspace.name} <small>{workspace.role}</small>
          </h2>
          <Link href={`/workspaces/${workspace.id}`}>Members</Link>
          <ul className="board-list">
            {boards
              .filter((b) => b.workspaceId === workspace.id)
              .map((board) => (
                <li key={board.id}>
                  <Link href={`/board/${board.id}`}>{board.title}</Link> <small>{board.role}</small>
                </li>
              ))}
          </ul>
          {can(workspace.role, "edit") && (
            <CreateForm
              url={`/api/workspaces/${workspace.id}/boards`}
              field="title"
              label="New board title"
              button="New board"
              openPrefix="/board/"
            />
          )}
        </section>
      ))}
      {shared.length > 0 && (
        <section className="workspace">
          <h2>Shared with you</h2>
          <ul className="board-list">
            {shared.map((board) => (
              <li key={board.id}>
                <Link href={`/board/${board.id}`}>{board.title}</Link> <small>{board.role}</small>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="workspace">
        <CreateForm url="/api/workspaces" field="name" label="New workspace name" button="New workspace" />
      </section>
    </main>
  );
}
