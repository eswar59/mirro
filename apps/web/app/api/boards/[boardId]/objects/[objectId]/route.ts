import { api } from "../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string; objectId: string }>;
}

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  const { boardId, objectId } = await params;
  return api().updateObject(request, boardId, objectId);
}
