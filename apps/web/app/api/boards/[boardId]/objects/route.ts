import { api } from "../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string }>;
}

export async function GET(request: Request, { params }: Context): Promise<Response> {
  return api().listObjects(request, (await params).boardId);
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  return api().createObject(request, (await params).boardId);
}
