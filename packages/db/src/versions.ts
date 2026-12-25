import type { VersionKind } from "@mirro/shared";
import { and, desc, eq, inArray, max } from "drizzle-orm";
import type { Db } from "./client";
import { boardVersions, users } from "./schema";

/** How many versions of each kind a board keeps. Named versions are kept forever. */
export const KEEP_VERSIONS: Record<Exclude<VersionKind, "named">, number> = { auto: 50, backup: 20 };

export interface VersionSummary {
  id: string;
  kind: VersionKind;
  name: string | null;
  objectCount: number;
  createdAt: Date;
  createdBy: string | null;
}

export async function saveVersion(
  db: Db,
  input: { boardId: string; kind: VersionKind; name?: string; objects: unknown[]; createdBy?: string },
): Promise<string> {
  const [version] = await db
    .insert(boardVersions)
    .values({
      boardId: input.boardId,
      kind: input.kind,
      name: input.name ?? null,
      objects: input.objects,
      objectCount: input.objects.length,
      createdBy: input.createdBy ?? null,
    })
    .returning({ id: boardVersions.id });
  if (input.kind !== "named") await pruneVersions(db, input.boardId, input.kind);
  return version!.id;
}

/** Deletes the oldest versions of this kind beyond the number kept. */
async function pruneVersions(db: Db, boardId: string, kind: Exclude<VersionKind, "named">): Promise<void> {
  const old = await db
    .select({ id: boardVersions.id })
    .from(boardVersions)
    .where(and(eq(boardVersions.boardId, boardId), eq(boardVersions.kind, kind)))
    .orderBy(desc(boardVersions.seq))
    .offset(KEEP_VERSIONS[kind]);
  if (old.length > 0) await db.delete(boardVersions).where(inArray(boardVersions.id, old.map((v) => v.id)));
}

/** Newest first, without the objects. */
export async function listVersions(db: Db, boardId: string): Promise<VersionSummary[]> {
  return db
    .select({
      id: boardVersions.id,
      kind: boardVersions.kind,
      name: boardVersions.name,
      objectCount: boardVersions.objectCount,
      createdAt: boardVersions.createdAt,
      createdBy: users.name,
    })
    .from(boardVersions)
    .leftJoin(users, eq(users.id, boardVersions.createdBy))
    .where(eq(boardVersions.boardId, boardId))
    .orderBy(desc(boardVersions.seq));
}

/** One version with its objects, or undefined if it is not a version of this board. */
export async function getVersion(db: Db, boardId: string, versionId: string) {
  const [version] = await db
    .select({
      id: boardVersions.id,
      kind: boardVersions.kind,
      name: boardVersions.name,
      objects: boardVersions.objects,
      objectCount: boardVersions.objectCount,
      createdAt: boardVersions.createdAt,
      createdBy: users.name,
    })
    .from(boardVersions)
    .leftJoin(users, eq(users.id, boardVersions.createdBy))
    .where(and(eq(boardVersions.id, versionId), eq(boardVersions.boardId, boardId)));
  return version;
}

/** When the board's newest version was made, or null if it has none. */
export async function latestVersionAt(db: Db, boardId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: max(boardVersions.createdAt) })
    .from(boardVersions)
    .where(eq(boardVersions.boardId, boardId));
  return row?.at ?? null;
}
