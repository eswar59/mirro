import { api } from "../../../../src/server/context";

export function POST(): Promise<Response> {
  return api().createEvalSession();
}
