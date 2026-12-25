import { comments } from "../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string; threadId: string }>;
}

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  const { boardId, threadId } = await params;
  return comments().resolve(request, boardId, threadId);
}
