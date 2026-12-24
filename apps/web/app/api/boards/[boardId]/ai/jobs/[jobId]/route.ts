import { api } from "../../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string; jobId: string }>;
}

export async function GET(request: Request, { params }: Context): Promise<Response> {
  const { boardId, jobId } = await params;
  return api().getAiJob(request, boardId, jobId);
}
