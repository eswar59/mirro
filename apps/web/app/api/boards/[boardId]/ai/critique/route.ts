import { api } from "../../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string }>;
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  return api().createCritiqueJob(request, (await params).boardId);
}
