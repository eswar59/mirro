import type { ZodType } from "zod";

export function problem(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

/** The parsed body, or a 400 Response saying what is wrong. */
export async function readBody<T>(request: Request, schema: ZodType<T>): Promise<T | Response> {
  const result = schema.safeParse(await request.json().catch(() => undefined));
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  return problem(400, issue ? [issue.path.join("."), issue.message].filter(Boolean).join(": ") : "Invalid body");
}
