import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema";

/** Works with both real Postgres and the in-process PGlite used by tests. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export function connect(url: string): { db: Db; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on("error", (error) => console.error("postgres pool error:", error.message));
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
