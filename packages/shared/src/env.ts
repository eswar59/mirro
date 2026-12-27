import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  AUTH_SECRET: z.string().min(32),
  INTERNAL_SECRET: z.string().min(32),
  // Hosts may give a private address without a scheme ("mirro-sync:10000").
  SYNC_HTTP_URL: z.preprocess(
    (value) => (typeof value === "string" && value && !value.includes("://") ? `http://${value}` : value),
    z.string().url().default("http://localhost:4001"),
  ),
  SYNC_WS_URL: z.string().url().default("ws://localhost:4001"),
  SYNC_PORT: z.coerce.number().int().positive().default(4001),
  // Only the exact string "true" turns the hooks on, so a typo fails safe.
  ENABLE_EVAL_HOOKS: z
    .string()
    .optional()
    .transform((value) => value === "true"),
  // "true" only behind a proxy that sets X-Forwarded-For (the host). Then per-IP limits apply.
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((value) => value === "true"),
  // The most AI tokens (input + output) all boards may use per UTC day. About $1 a day on a small model.
  AI_DAILY_TOKEN_LIMIT: z.coerce.number().int().positive().default(2_000_000),
  // Only the AI worker uses these. Without a key, AI jobs fail with a clear message.
  GEMINI_API_KEY: z
    .string()
    .optional()
    .transform((value) => value || undefined),
  GEMINI_MODEL: z
    .string()
    .optional()
    .transform((value) => value || "gemini-3.5-flash-lite"),
});

export type Env = z.infer<typeof envSchema>;

/** Reads settings, or throws one error naming every bad variable (never its value). */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // Hosts like Heroku choose the port and pass it as PORT.
  const result = envSchema.safeParse({ ...source, SYNC_PORT: source.SYNC_PORT ?? source.PORT });
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
  throw new Error(`Invalid environment variables:\n${problems.join("\n")}`);
}
