import { comments } from "../../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string; threadId: string }>;
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { boardId, threadId } = await params;
  return comments().reply(request, boardId, threadId);
}
