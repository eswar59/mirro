import { versions } from "../../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string; versionId: string }>;
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { boardId, versionId } = await params;
  return versions().restore(request, boardId, versionId);
}
