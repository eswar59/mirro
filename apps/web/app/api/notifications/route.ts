import { comments } from "../../../src/server/context";

export async function GET(request: Request): Promise<Response> {
  return comments().listNotifications(request);
}
