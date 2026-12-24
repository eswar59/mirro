import { createHash, randomBytes } from "node:crypto";
import { type LinkRole, type Role, atLeast } from "@mirro/shared";
import { and, asc, eq, isNotNull, isNull, or } from "drizzle-orm";
import type { Db } from "./client";
import { getBoardAccess } from "./members";
import { boardMembers, boards, shareLinks, users, workspaceMembers, workspaces } from "./schema";

/** The request clashes with what is stored (an email in use, the last owner). The message is for the user. */
export class ConflictError extends Error {}

const LAST_OWNER = "A workspace needs at least one owner. Make someone else an owner first.";

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } };
  return e.code === "23505" || e.cause?.code === "23505";
}

/** A new user with their own workspace, in one transaction. */
export async function createAccount(
  db: Db,
  account: { name: string; email: string; passwordHash: string },
): Promise<{ userId: string; workspaceId: string }> {
  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx.insert(users).values(account).returning({ id: users.id });
      const [workspace] = await tx
        .insert(workspaces)
        .values({ name: `${account.name}'s workspace` })
        .returning({ id: workspaces.id });
      await tx.insert(workspaceMembers).values({ workspaceId: workspace!.id, userId: user!.id, role: "owner" });
      return { userId: user!.id, workspaceId: workspace!.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("An account with this email already exists.");
    throw error;
  }
}

export async function findUserByEmail(db: Db, email: string) {
  const [user] = await db
    .select({ id: users.id, name: users.name, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, email));
  return user;
}

export async function getUser(db: Db, id: string) {
  const [user] = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, id));
  return user;
}

export async function listWorkspaces(db: Db, userId: string) {
  return db
    .select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaces.createdAt));
}

/** Boards in the user's workspaces, plus boards shared with them by link. */
export async function listBoards(db: Db, userId: string) {
  const rows = await db
    .select({
      id: boards.id,
      title: boards.title,
      workspaceId: boards.workspaceId,
      workspaceName: workspaces.name,
      boardRole: boardMembers.role,
      workspaceRole: workspaceMembers.role,
    })
    .from(boards)
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .leftJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, boards.workspaceId), eq(workspaceMembers.userId, userId)),
    )
    .leftJoin(boardMembers, and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, userId)))
    .where(or(isNotNull(workspaceMembers.userId), isNotNull(boardMembers.userId)))
    .orderBy(asc(boards.createdAt));
  return rows.map(({ boardRole, workspaceRole, ...board }) => ({
    ...board,
    role: (boardRole ?? workspaceRole)!,
  }));
}

export async function createWorkspace(db: Db, userId: string, name: string): Promise<string> {
  return db.transaction(async (tx) => {
    const [workspace] = await tx.insert(workspaces).values({ name }).returning({ id: workspaces.id });
    await tx.insert(workspaceMembers).values({ workspaceId: workspace!.id, userId, role: "owner" });
    return workspace!.id;
  });
}

export async function getWorkspaceRole(db: Db, workspaceId: string, userId: string): Promise<Role | null> {
  const [row] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  return row?.role ?? null;
}

export async function createBoard(db: Db, workspaceId: string, title: string): Promise<string> {
  const [board] = await db.insert(boards).values({ workspaceId, title }).returning({ id: boards.id });
  return board!.id;
}

export async function getBoardSummary(db: Db, boardId: string) {
  const [board] = await db
    .select({ id: boards.id, title: boards.title, workspaceId: boards.workspaceId })
    .from(boards)
    .where(eq(boards.id, boardId));
  return board;
}

export async function listWorkspaceMembers(db: Db, workspaceId: string) {
  return db
    .select({ userId: users.id, name: users.name, email: users.email, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .orderBy(asc(users.name));
}

/** Returns false if the person is already a member (their role is left alone). */
export async function addWorkspaceMember(
  db: Db,
  workspaceId: string,
  userId: string,
  role: Role,
): Promise<boolean> {
  const rows = await db
    .insert(workspaceMembers)
    .values({ workspaceId, userId, role })
    .onConflictDoNothing()
    .returning({ userId: workspaceMembers.userId });
  return rows.length > 0;
}

/**
 * Changes a role or removes a member, but never leaves a workspace without an
 * owner. The owner rows are locked first, so two owners who demote each other
 * at the same moment cannot both succeed.
 */
async function changeMembership(
  db: Db,
  workspaceId: string,
  userId: string,
  role: Role | null,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const owners = await tx
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "owner")))
      .for("update");
    const isOwner = owners.some((o) => o.userId === userId);
    if (isOwner && role !== "owner" && owners.length === 1) throw new ConflictError(LAST_OWNER);

    const where = and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId));
    const rows = role
      ? await tx.update(workspaceMembers).set({ role }).where(where).returning({ userId: workspaceMembers.userId })
      : await tx.delete(workspaceMembers).where(where).returning({ userId: workspaceMembers.userId });
    return rows.length > 0;
  });
}

export const setWorkspaceRole = (db: Db, workspaceId: string, userId: string, role: Role) =>
  changeMembership(db, workspaceId, userId, role);

export const removeWorkspaceMember = (db: Db, workspaceId: string, userId: string) =>
  changeMembership(db, workspaceId, userId, null);

/** People who joined this board through a share link. */
export async function listBoardMembers(db: Db, boardId: string) {
  return db
    .select({ userId: users.id, name: users.name, email: users.email, role: boardMembers.role })
    .from(boardMembers)
    .innerJoin(users, eq(users.id, boardMembers.userId))
    .where(eq(boardMembers.boardId, boardId))
    .orderBy(asc(users.name));
}

export async function setBoardMemberRole(db: Db, boardId: string, userId: string, role: LinkRole) {
  const rows = await db
    .update(boardMembers)
    .set({ role })
    .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, userId)))
    .returning({ userId: boardMembers.userId });
  return rows.length > 0;
}

export async function removeBoardMember(db: Db, boardId: string, userId: string) {
  const rows = await db
    .delete(boardMembers)
    .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, userId)))
    .returning({ userId: boardMembers.userId });
  return rows.length > 0;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** The token is returned once, to put in the link. Only its hash is kept. */
export async function createShareLink(db: Db, boardId: string, role: LinkRole, createdBy: string) {
  const token = randomBytes(24).toString("base64url");
  const [link] = await db
    .insert(shareLinks)
    .values({ boardId, role, createdBy, tokenHash: hashToken(token) })
    .returning({ id: shareLinks.id, role: shareLinks.role, createdAt: shareLinks.createdAt });
  return { ...link!, token };
}

export async function listShareLinks(db: Db, boardId: string) {
  return db
    .select({ id: shareLinks.id, role: shareLinks.role, createdAt: shareLinks.createdAt, createdBy: users.name })
    .from(shareLinks)
    .leftJoin(users, eq(users.id, shareLinks.createdBy))
    .where(and(eq(shareLinks.boardId, boardId), isNull(shareLinks.revokedAt)))
    .orderBy(asc(shareLinks.createdAt));
}

export async function revokeShareLink(db: Db, boardId: string, linkId: string): Promise<boolean> {
  const rows = await db
    .update(shareLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(shareLinks.id, linkId), eq(shareLinks.boardId, boardId), isNull(shareLinks.revokedAt)))
    .returning({ id: shareLinks.id });
  return rows.length > 0;
}

/** An active link and the board it opens, or undefined (unknown or revoked). */
export async function findShareLink(db: Db, token: string) {
  const [link] = await db
    .select({ boardId: shareLinks.boardId, role: shareLinks.role, boardTitle: boards.title })
    .from(shareLinks)
    .innerJoin(boards, eq(boards.id, shareLinks.boardId))
    .where(and(eq(shareLinks.tokenHash, hashToken(token)), isNull(shareLinks.revokedAt)));
  return link;
}

/**
 * Joins the board with the link's role. Someone who already has that role or a
 * higher one keeps theirs: a viewer link never demotes an editor.
 */
export async function redeemShareLink(
  db: Db,
  token: string,
  userId: string,
): Promise<{ boardId: string; role: Role; changed: boolean } | null> {
  const link = await findShareLink(db, token);
  if (!link) return null;
  const { role: current } = await getBoardAccess(db, link.boardId, userId);
  if (current && atLeast(current, link.role)) return { boardId: link.boardId, role: current, changed: false };
  await db
    .insert(boardMembers)
    .values({ boardId: link.boardId, userId, role: link.role })
    .onConflictDoUpdate({ target: [boardMembers.boardId, boardMembers.userId], set: { role: link.role } });
  return { boardId: link.boardId, role: link.role, changed: true };
}
