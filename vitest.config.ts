import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "scripts/**/*.test.ts"],
    // Each test file starts its own in-memory Postgres; under load that can take a while.
    hookTimeout: 30_000,
  },
});
