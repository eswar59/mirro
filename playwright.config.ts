import { defineConfig } from "@playwright/test";

/** Set it to test a deployed site instead: nothing is started then. */
const live = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: "e2e",
  timeout: 45_000,
  // The dev server stops to compile a page the first time it is opened, which can stall the other worker for seconds.
  expect: { timeout: live ? 5_000 : 10_000 },
  fullyParallel: true,
  workers: 2,
  use: {
    baseURL: live ?? "http://localhost:3000",
    // Windows already has Edge, so nothing needs to be downloaded there.
    channel: process.platform === "win32" ? "msedge" : undefined,
    viewport: { width: 1280, height: 720 },
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "main", testIgnore: /(resilience|performance)\.spec\.ts/ },
    // Timed, and it sends 2,000 edits: alone, after the rest, so neither slows the other. Only it: --project perf --no-deps
    { name: "perf", testMatch: /performance\.spec\.ts/, dependencies: ["main"] },
    // Crashes the sync server, so it runs alone, after the rest. To run only it: --project crash --no-deps
    { name: "crash", testMatch: /resilience\.spec\.ts/, dependencies: ["perf"] },
  ],
  webServer: live
    ? undefined
    : [
        {
          // Sync and the AI worker, plus a control port so tests can crash sync (e2e/servers.ts).
          command: "npx tsx e2e/servers.ts",
          url: "http://localhost:4099/status",
          reuseExistingServer: true,
          timeout: 60_000,
        },
        {
          command: "npm run dev:web",
          url: "http://localhost:3000",
          reuseExistingServer: true,
          timeout: 60_000,
        },
      ],
});
