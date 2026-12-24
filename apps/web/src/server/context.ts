import { connect } from "@mirro/db";
import { type Env, parseEnv } from "@mirro/shared/env";
import { type Api, createApi } from "./api";

// Kept on globalThis because Next.js reloads modules during development, and
// each reload would otherwise open another database pool.
const store = globalThis as typeof globalThis & { mirroEnv?: Env; mirroApi?: Api };

/** Server only. Read on first use, so "next build" does not need any settings. */
export function settings(): Env {
  store.mirroEnv ??= parseEnv(process.env);
  return store.mirroEnv;
}

export function api(): Api {
  if (!store.mirroApi) {
    const env = settings();
    store.mirroApi = createApi({
      db: connect(env.DATABASE_URL).db,
      authSecret: env.AUTH_SECRET,
      internalSecret: env.INTERNAL_SECRET,
      syncHttpUrl: env.SYNC_HTTP_URL,
      evalHooks: env.ENABLE_EVAL_HOOKS,
    });
  }
  return store.mirroApi;
}
