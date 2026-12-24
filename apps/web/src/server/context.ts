import { connect } from "@mirro/db";
import { type Env, parseEnv } from "@mirro/shared/env";
import { type AccountsApi, createAccountsApi } from "./accounts";
import { type Api, type ApiDeps, createApi } from "./api";

// Kept on globalThis because Next.js reloads modules during development, and
// each reload would otherwise open another database pool.
const store = globalThis as typeof globalThis & {
  mirroEnv?: Env;
  mirroDeps?: ApiDeps;
  mirroApi?: Api;
  mirroAccounts?: AccountsApi;
};

/** Server only. Read on first use, so "next build" does not need any settings. */
export function settings(): Env {
  store.mirroEnv ??= parseEnv(process.env);
  return store.mirroEnv;
}

function deps(): ApiDeps {
  if (!store.mirroDeps) {
    const env = settings();
    store.mirroDeps = {
      db: connect(env.DATABASE_URL).db,
      authSecret: env.AUTH_SECRET,
      internalSecret: env.INTERNAL_SECRET,
      syncHttpUrl: env.SYNC_HTTP_URL,
      evalHooks: env.ENABLE_EVAL_HOOKS,
    };
  }
  return store.mirroDeps;
}

export function api(): Api {
  store.mirroApi ??= createApi(deps());
  return store.mirroApi;
}

export function accounts(): AccountsApi {
  store.mirroAccounts ??= createAccountsApi(deps());
  return store.mirroAccounts;
}

/** For server components that read the database directly. */
export const db = () => deps().db;
