import { JOB_STATUSES, type JobKind, ROLES } from "@mirro/shared";
import {
  bigserial,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const bytes = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
});

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const roleEnum = pgEnum("role", ROLES);

export const users = pgTable("users", {
  id: id(),
  name: text("name").notNull(),
  // Null for the temporary users made by the eval hook.
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  createdAt: createdAt(),
});

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index().on(t.userId)],
);

export const boards = pgTable(
  "boards",
  {
    id: id(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId)],
);

/** A role on one board. It overrides the person's workspace role. */
export const boardMembers = pgTable(
  "board_members",
  {
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull(),
  },
  (t) => [primaryKey({ columns: [t.boardId, t.userId] }), index().on(t.userId)],
);

/** Edits saved since the last snapshot. */
export const boardUpdates = pgTable(
  "board_updates",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    data: bytes("data").notNull(),
  },
  (t) => [index().on(t.boardId, t.seq)],
);

/** The whole board as of the last compaction. */
export const boardSnapshots = pgTable("board_snapshots", {
  boardId: text("board_id")
    .primaryKey()
    .references(() => boards.id, { onDelete: "cascade" }),
  data: bytes("data").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const jobStatusEnum = pgEnum("job_status", JOB_STATUSES);

/** What a job works on besides its prompt: the notes of a cluster job. */
export interface JobInput {
  noteIds?: string[];
}

export interface JobResult {
  objectIds: string[];
  bounds: { x: number; y: number; w: number; h: number };
}

/** The AI job queue. Workers claim rows with FOR UPDATE SKIP LOCKED. */
export const aiJobs = pgTable(
  "ai_jobs",
  {
    id: id(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<JobKind>().notNull(),
    prompt: text("prompt").notNull(),
    input: jsonb("input").$type<JobInput>(),
    status: jobStatusEnum("status").notNull().default("queued"),
    /** How many times a worker has claimed it. */
    attempts: integer("attempts").notNull().default(0),
    /** Not claimed again before this time (a retry waits a little). */
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    /** Changes on every claim, so a worker that lost its claim cannot write. */
    claimToken: text("claim_token"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    error: text("error"),
    result: jsonb("result").$type<JobResult>(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.status, t.runAfter), index().on(t.boardId)],
);

/** A link that lets anyone who is logged in join a board with a role. */
export const shareLinks = pgTable(
  "share_links",
  {
    id: id(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull(),
    /** SHA-256 of the secret in the link. The secret itself is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index().on(t.boardId)],
);
