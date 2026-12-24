import { accounts } from "../../../src/server/context";

export async function POST(request: Request): Promise<Response> {
  return accounts().createWorkspace(request);
}
