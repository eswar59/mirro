import { ROLES, type Role } from "@mirro/shared";
import { and, eq } from "drizzle-orm";
import type { Db } from "./client";
import { boardMembers, boards, users, workspaceMembers, workspaces } from "./schema";

export interface BoardAccess {
  boardExists: boolean;
  userName: string | null;
  role: Role | null;
}

export async function getBoardAccess(
  db: Db,
  boardId: string,
  userId: string,
): Promise<BoardAccess> {
  const [row] = await db
    .select({
      userName: users.name,
      boardRole: boardMembers.role,
      workspaceRole: workspaceMembers.role,
    })
    .from(boards)
    .leftJoin(users, eq(users.id, userId))
    .leftJoin(boardMembers, and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, userId)))
    .leftJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, boards.workspaceId), eq(workspaceMembers.userId, userId)),
    )
    .where(eq(boards.id, boardId));
  return {
    boardExists: row !== undefined,
    userName: row?.userName ?? null,
    role: row?.boardRole ?? row?.workspaceRole ?? null,
  };
}

/** A fresh board with one user per role, used by the eval hook and by tests. */
export async function createEvalBoard(
  db: Db,
): Promise<{ boardId: string; userIds: Record<Role, string> }> {
  const boardId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  const userIds = Object.fromEntries(ROLES.map((r) => [r, crypto.randomUUID()])) as Record<
    Role,
    string
  >;
  await db.transaction(async (tx) => {
    await tx.insert(workspaces).values({ id: workspaceId, name: "Eval workspace" });
    await tx
      .insert(users)
      .values(ROLES.map((r) => ({ id: userIds[r], name: r[0]!.toUpperCase() + r.slice(1) })));
    await tx
      .insert(workspaceMembers)
      .values(ROLES.map((role) => ({ workspaceId, userId: userIds[role], role })));
    await tx.insert(boards).values({ id: boardId, workspaceId, title: "Eval board" });
  });
  return { boardId, userIds };
}
