import { accounts } from "../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string; linkId: string }>;
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  const { boardId, linkId } = await params;
  return accounts().revokeLink(request, boardId, linkId);
}
