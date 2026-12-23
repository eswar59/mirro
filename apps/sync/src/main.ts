import { connect } from "@mirro/db";
import { parseEnv } from "@mirro/shared/env";
import { startSyncServer } from "./server";

const env = parseEnv(process.env);
const { db, close } = connect(env.DATABASE_URL);
const server = await startSyncServer({
  db,
  authSecret: env.AUTH_SECRET,
  internalSecret: env.INTERNAL_SECRET,
  port: env.SYNC_PORT,
});
console.log(`Sync server listening on port ${server.port}`);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  try {
    await server.close();
    await close();
    process.exit(0);
  } catch (error) {
    console.error("Shutdown could not save everything:", error);
    process.exit(1);
  }
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
