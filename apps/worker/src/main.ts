import { connect, pruneRateLimits, recordAiUsage } from "@mirro/db";
import { parseEnv } from "@mirro/shared/env";
import { geminiLlm, notConfiguredLlm } from "./llm";
import { startWorker } from "./worker";

const env = parseEnv(process.env);
const { db, close } = connect(env.DATABASE_URL);
if (!env.GEMINI_API_KEY) {
  console.warn("GEMINI_API_KEY is not set. AI jobs will fail with a message saying so.");
}
const llm = env.GEMINI_API_KEY
  ? geminiLlm({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, onUsage: (usage) => recordAiUsage(db, usage) })
  : notConfiguredLlm();

const worker = startWorker({
  db,
  llm,
  syncHttpUrl: env.SYNC_HTTP_URL,
  internalSecret: env.INTERNAL_SECRET,
  dailyTokenLimit: env.AI_DAILY_TOKEN_LIMIT,
});
// Housekeeping: old rate-limit counters, once an hour.
const prune = setInterval(() => void pruneRateLimits(db).catch((error) => console.error("Pruning failed:", error)), 60 * 60_000);
console.log(`AI worker started (model ${env.GEMINI_MODEL})`);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  clearInterval(prune);
  await worker.stop();
  await close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
