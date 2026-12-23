import { type Db, createEvalBoard, schema } from "@mirro/db";
import { createTestDb } from "@mirro/db/testing";
import { ROLES, type Role } from "@mirro/shared";
import { eq } from "drizzle-orm";
import { SignJWT, UnsecuredJWT } from "jose";
import { afterAll, beforeAll, expect, it } from "vitest";
import { bearerToken, requireAccess, signToken, verifyToken } from "../src";

const SECRET = "s".repeat(32);
let db: Db;
let close: () => Promise<void>;
let boardId: string;
let userIds: Record<Role, string>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  ({ boardId, userIds } = await createEvalBoard(db));
});
afterAll(() => close());

const access = async (role: Role, permission: "read" | "edit", board = boardId) =>
  requireAccess(db, SECRET, await signToken(userIds[role], SECRET), board, permission);

it("round-trips a user id", async () => {
  expect(await verifyToken(await signToken("u1", SECRET), SECRET)).toBe("u1");
});

it("refuses missing, expired, tampered, unsigned and never-expiring tokens", async () => {
  const good = await signToken("u1", SECRET);
  const [header, , signature] = good.split(".");
  const forgedBody = Buffer.from(JSON.stringify({ sub: "admin", exp: 9e9 })).toString("base64url");
  const bad = [
    null,
    "",
    "garbage",
    await signToken("u1", SECRET, "-1s"),
    await signToken("u1", "x".repeat(32)),
    `${header}.${forgedBody}.${signature}`,
    new UnsecuredJWT().setSubject("u1").setExpirationTime("1h").encode(),
    await new SignJWT()
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("u1")
      .sign(new TextEncoder().encode(SECRET)),
  ];
  for (const token of bad) {
    await expect(verifyToken(token, SECRET), String(token)).rejects.toMatchObject({ status: 401 });
  }
});

it("reads a bearer header", () => {
  expect(bearerToken("Bearer abc")).toBe("abc");
  expect(bearerToken("Basic abc")).toBeNull();
  expect(bearerToken(null)).toBeNull();
});

it("lets every role read, but only owner and editor edit", async () => {
  for (const role of ROLES) {
    expect(await access(role, "read")).toMatchObject({ role, userId: userIds[role] });
    const edit = access(role, "edit");
    if (role === "owner" || role === "editor") await expect(edit).resolves.toBeTruthy();
    else await expect(edit).rejects.toMatchObject({ status: 403 });
  }
});

it("refuses other boards and unknown boards", async () => {
  const other = await createEvalBoard(db);
  await expect(access("owner", "read", other.boardId)).rejects.toMatchObject({ status: 403 });
  await expect(access("owner", "read", "missing")).rejects.toMatchObject({ status: 404 });
});

it("applies role changes at once, and a board role overrides the workspace role", async () => {
  const token = await signToken(userIds.editor, SECRET);
  const edit = () => requireAccess(db, SECRET, token, boardId, "edit");
  await expect(edit()).resolves.toMatchObject({ role: "editor" });
  await db.insert(schema.boardMembers).values({ boardId, userId: userIds.editor, role: "viewer" });
  await expect(edit()).rejects.toMatchObject({ status: 403 });
  await db.delete(schema.boardMembers).where(eq(schema.boardMembers.userId, userIds.editor));
  await expect(edit()).resolves.toMatchObject({ role: "editor" });
});
