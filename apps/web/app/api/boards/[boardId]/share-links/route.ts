import { accounts } from "../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string }>;
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { boardId } = await params;
  return accounts().createLink(request, boardId);
}
