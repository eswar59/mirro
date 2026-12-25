import { versions } from "../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string; versionId: string }>;
}

export async function GET(request: Request, { params }: Context): Promise<Response> {
  const { boardId, versionId } = await params;
  return versions().get(request, boardId, versionId);
}
