import { comments } from "../../../../src/server/context";

export async function POST(request: Request): Promise<Response> {
  return comments().readNotifications(request);
}
