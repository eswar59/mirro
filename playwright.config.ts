import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 45_000,
  fullyParallel: true,
  workers: 2,
  use: {
    baseURL: "http://localhost:3000",
    // Windows already has Edge, so nothing needs to be downloaded there.
    channel: process.platform === "win32" ? "msedge" : undefined,
    viewport: { width: 1280, height: 720 },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run dev",
    url: "http://localhost:3000",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
