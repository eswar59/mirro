import { accounts } from "../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string }>;
}

export async function GET(request: Request, { params }: Context): Promise<Response> {
  const { boardId } = await params;
  return accounts().listSharing(request, boardId);
}
