/**
 * Starts the sync server and the AI worker for the browser tests, and lets a
 * test crash the sync server and bring it back. Playwright starts this file.
 *
 *   GET  /status                 { managed, up }
 *   POST /crash?downMs=2000      kills sync at once (no saving), starts it again after downMs
 *
 * If a sync server is already running (npm run dev), it is left alone and
 * "managed" is false, so tests that need a crash skip themselves.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:http";

const CONTROL_PORT = Number(process.env.E2E_CONTROL_PORT ?? 4099);
const SYNC_HEALTH = "http://localhost:4001/health";
const root = new URL("..", import.meta.url);

const isUp = () =>
  fetch(SYNC_HEALTH, { signal: AbortSignal.timeout(1_000) })
    .then((response) => response.ok)
    .catch(() => false);

function run(entry: string): ChildProcess {
  const child = spawn(process.execPath, ["--env-file=.env", "--import", "tsx", entry], {
    cwd: root,
    stdio: "inherit",
  });
  child.on("error", (error) => console.error(`${entry} could not start:`, error));
  return child;
}

async function waitUntilUp(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await isUp())) {
    if (Date.now() > deadline) throw new Error("The sync server did not start");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const managed = !(await isUp());
let sync: ChildProcess | null = null;
const children: ChildProcess[] = [];
if (managed) {
  sync = run("apps/sync/src/main.ts");
  children.push(run("apps/worker/src/main.ts"));
  await waitUntilUp();
} else {
  console.log("A sync server is already running: using it. Crash tests will be skipped.");
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://control");
  const reply = (status: number, body: object) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && url.pathname === "/status") {
    void isUp().then((up) => reply(200, { managed, up }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/crash") {
    if (!managed) return reply(409, { error: "The sync server is not started by the tests" });
    const downMs = Math.min(30_000, Number(url.searchParams.get("downMs") ?? 2_000));
    // On Windows kill() always ends the process at once; elsewhere SIGKILL does. Either way nothing is saved on the way out.
    sync?.kill("SIGKILL");
    setTimeout(() => {
      sync = run("apps/sync/src/main.ts");
    }, downMs);
    return reply(202, { downMs });
  }
  reply(404, { error: "Not found" });
}).listen(CONTROL_PORT, "127.0.0.1", () => console.log(`Test control on port ${CONTROL_PORT}`));

function stopAll(): void {
  sync?.kill();
  for (const child of children) child.kill();
  process.exit(0);
}
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);
