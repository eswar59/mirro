import { accounts } from "../../../../../../src/server/context";

interface Context {
  params: Promise<{ workspaceId: string; userId: string }>;
}

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  const { workspaceId, userId } = await params;
  return accounts().changeRole(request, workspaceId, userId);
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  const { workspaceId, userId } = await params;
  return accounts().removeMember(request, workspaceId, userId);
}
