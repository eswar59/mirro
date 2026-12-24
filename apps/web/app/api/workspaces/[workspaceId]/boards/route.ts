import { accounts } from "../../../../../src/server/context";

interface Context {
  params: Promise<{ workspaceId: string }>;
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { workspaceId } = await params;
  return accounts().createBoard(request, workspaceId);
}
