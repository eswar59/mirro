import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const pool = new pg.Pool({ connectionString: url, max: 1 });
await migrate(drizzle(pool), {
  migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
});
await pool.end();
console.log("Database is up to date");
