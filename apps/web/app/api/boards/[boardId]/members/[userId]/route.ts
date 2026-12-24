import { accounts } from "../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string; userId: string }>;
}

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  const { boardId, userId } = await params;
  return accounts().changeBoardMember(request, boardId, userId);
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  const { boardId, userId } = await params;
  return accounts().removeBoardMember(request, boardId, userId);
}
