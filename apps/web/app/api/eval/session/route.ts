import { api } from "../../../../src/server/context";

export function POST(request: Request): Promise<Response> {
  return api().createEvalSession(request);
}
