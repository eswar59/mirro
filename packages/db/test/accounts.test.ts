import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ConflictError,
  type Db,
  addWorkspaceMember,
  createAccount,
  createBoard,
  createShareLink,
  findShareLink,
  getBoardAccess,
  listBoards,
  listShareLinks,
  redeemShareLink,
  removeWorkspaceMember,
  revokeShareLink,
  schema,
  setWorkspaceRole,
} from "../src";
import { createTestDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;
let n = 0;
const account = (name = "Ana") => createAccount(db, { name, email: `${name}${++n}@x.io`, passwordHash: "h" });

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());

describe("accounts", () => {
  it("gives every new user their own workspace as owner", async () => {
    const { userId, workspaceId } = await account();
    const [member] = await db
      .select()
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.userId, userId));
    expect(member).toMatchObject({ workspaceId, role: "owner" });
  });

  it("refuses a second account with the same email", async () => {
    await createAccount(db, { name: "A", email: "same@x.io", passwordHash: "h" });
    await expect(createAccount(db, { name: "B", email: "same@x.io", passwordHash: "h" })).rejects.toThrow(
      ConflictError,
    );
  });
});

describe("owners", () => {
  it("never removes or demotes the last owner", async () => {
    const ana = await account("Ana");
    const ben = await account("Ben");
    await expect(setWorkspaceRole(db, ana.workspaceId, ana.userId, "editor")).rejects.toThrow(ConflictError);
    await expect(removeWorkspaceMember(db, ana.workspaceId, ana.userId)).rejects.toThrow(ConflictError);

    await addWorkspaceMember(db, ana.workspaceId, ben.userId, "owner");
    expect(await setWorkspaceRole(db, ana.workspaceId, ana.userId, "editor")).toBe(true);
    await expect(removeWorkspaceMember(db, ana.workspaceId, ben.userId)).rejects.toThrow(ConflictError);
  });

  it("lets only one of two owners demote the other at the same moment", async () => {
    const ana = await account("Ana");
    const ben = await account("Ben");
    await addWorkspaceMember(db, ana.workspaceId, ben.userId, "owner");
    const results = await Promise.allSettled([
      setWorkspaceRole(db, ana.workspaceId, ana.userId, "editor"),
      setWorkspaceRole(db, ana.workspaceId, ben.userId, "editor"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const owners = await db
      .select()
      .from(schema.workspaceMembers)
      .where(and(eq(schema.workspaceMembers.workspaceId, ana.workspaceId), eq(schema.workspaceMembers.role, "owner")));
    expect(owners).toHaveLength(1);
  });
});

describe("share links", () => {
  it("stores only a hash, joins with the link's role, and stops working when revoked", async () => {
    const ana = await account("Ana");
    const ben = await account("Ben");
    const boardId = await createBoard(db, ana.workspaceId, "Plan");
    const link = await createShareLink(db, boardId, "editor", ana.userId);

    const [row] = await db.select().from(schema.shareLinks).where(eq(schema.shareLinks.id, link.id));
    expect(row!.tokenHash).not.toBe(link.token);
    expect(JSON.stringify(row)).not.toContain(link.token);

    expect(await redeemShareLink(db, link.token, ben.userId)).toEqual({ boardId, role: "editor", changed: true });
    expect((await getBoardAccess(db, boardId, ben.userId)).role).toBe("editor");
    expect((await listBoards(db, ben.userId)).map((b) => b.title)).toContain("Plan");

    expect(await revokeShareLink(db, boardId, link.id)).toBe(true);
    expect(await findShareLink(db, link.token)).toBeUndefined();
    expect(await redeemShareLink(db, link.token, (await account("Cy")).userId)).toBeNull();
    expect(await listShareLinks(db, boardId)).toEqual([]);
  });

  it("never lowers a role: a viewer link leaves an editor an editor", async () => {
    const ana = await account("Ana");
    const ben = await account("Ben");
    await addWorkspaceMember(db, ana.workspaceId, ben.userId, "editor");
    const boardId = await createBoard(db, ana.workspaceId, "Plan");
    const viewerLink = await createShareLink(db, boardId, "viewer", ana.userId);
    expect(await redeemShareLink(db, viewerLink.token, ben.userId)).toMatchObject({ role: "editor", changed: false });
    expect((await getBoardAccess(db, boardId, ben.userId)).role).toBe("editor");
  });

  it("does not accept a link from another board's revoke call", async () => {
    const ana = await account("Ana");
    const one = await createBoard(db, ana.workspaceId, "One");
    const two = await createBoard(db, ana.workspaceId, "Two");
    const link = await createShareLink(db, one, "viewer", ana.userId);
    expect(await revokeShareLink(db, two, link.id)).toBe(false);
    expect(await findShareLink(db, link.token)).toBeDefined();
  });
});
