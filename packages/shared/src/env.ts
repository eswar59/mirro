import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  AUTH_SECRET: z.string().min(32),
  INTERNAL_SECRET: z.string().min(32),
  SYNC_HTTP_URL: z.string().url().default("http://localhost:4001"),
  SYNC_WS_URL: z.string().url().default("ws://localhost:4001"),
  SYNC_PORT: z.coerce.number().int().positive().default(4001),
  // Only the exact string "true" turns the hooks on, so a typo fails safe.
  ENABLE_EVAL_HOOKS: z
    .string()
    .optional()
    .transform((value) => value === "true"),
});

export type Env = z.infer<typeof envSchema>;

/** Reads settings, or throws one error naming every bad variable (never its value). */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
  throw new Error(`Invalid environment variables:\n${problems.join("\n")}`);
}
