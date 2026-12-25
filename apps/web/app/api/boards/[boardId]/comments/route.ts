import { comments } from "../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string }>;
}

export async function GET(request: Request, { params }: Context): Promise<Response> {
  return comments().listThreads(request, (await params).boardId);
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  return comments().createThread(request, (await params).boardId);
}
