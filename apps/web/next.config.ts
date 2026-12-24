import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// All services share the .env file in the repo root.
const root = path.resolve(import.meta.dirname, "../..");
const envFile = path.join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config: NextConfig = {
  transpilePackages: ["@mirro/auth", "@mirro/db", "@mirro/shared", "@mirro/sync-client"],
  turbopack: { root },
  outputFileTracingRoot: root,
};

export default config;
