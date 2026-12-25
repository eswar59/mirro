import { versions } from "../../../../../src/server/context";

interface Context {
  params: Promise<{ boardId: string }>;
}

export async function GET(request: Request, { params }: Context): Promise<Response> {
  return versions().list(request, (await params).boardId);
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  return versions().save(request, (await params).boardId);
}
