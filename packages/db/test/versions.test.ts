import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Db, KEEP_VERSIONS, createEvalBoard, getVersion, latestVersionAt, listVersions, saveVersion } from "../src";
import { createTestDb } from "../src/testing";

let db: Db;
let close: () => Promise<void>;
let boardId: string;
let owner: string;
const objects = [{ id: "a", type: "sticky", x: 0, y: 0, w: 1, h: 1, z: 1, text: "hi" }];

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());
beforeEach(async () => {
  const board = await createEvalBoard(db);
  boardId = board.boardId;
  owner = board.userIds.owner;
});

describe("versions", () => {
  it("lists versions newest first without their objects, and opens one with them", async () => {
    expect(await latestVersionAt(db, boardId)).toBeNull();
    const first = await saveVersion(db, { boardId, kind: "auto", objects: [] });
    const named = await saveVersion(db, { boardId, kind: "named", name: "Before the workshop", objects, createdBy: owner });

    const list = await listVersions(db, boardId);
    expect(list.map((v) => [v.id, v.kind, v.name, v.objectCount, v.createdBy])).toEqual([
      [named, "named", "Before the workshop", 1, "Owner"],
      [first, "auto", null, 0, null],
    ]);
    expect(list[0]).not.toHaveProperty("objects");
    expect(await getVersion(db, boardId, named)).toMatchObject({ name: "Before the workshop", objects });
    expect(await latestVersionAt(db, boardId)).toEqual(list[0]!.createdAt);
  });

  it("never opens a version through another board", async () => {
    const id = await saveVersion(db, { boardId, kind: "named", name: "mine", objects });
    const other = await createEvalBoard(db);
    expect(await getVersion(db, other.boardId, id)).toBeUndefined();
    expect(await listVersions(db, other.boardId)).toEqual([]);
  });

  it("keeps only the newest automatic versions, and every named one", async () => {
    await saveVersion(db, { boardId, kind: "named", name: "keep me", objects });
    const auto: string[] = [];
    for (let i = 0; i < KEEP_VERSIONS.auto + 3; i++) auto.push(await saveVersion(db, { boardId, kind: "auto", objects }));
    const list = await listVersions(db, boardId);
    expect(list.filter((v) => v.kind === "auto").map((v) => v.id)).toEqual(auto.slice(3).reverse());
    expect(list.filter((v) => v.kind === "named")).toHaveLength(1);
  });
});
