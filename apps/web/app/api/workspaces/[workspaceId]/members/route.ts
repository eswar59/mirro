import { accounts } from "../../../../../src/server/context";

interface Context {
  params: Promise<{ workspaceId: string }>;
}

export async function GET(request: Request, { params }: Context): Promise<Response> {
  const { workspaceId } = await params;
  return accounts().listMembers(request, workspaceId);
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { workspaceId } = await params;
  return accounts().invite(request, workspaceId);
}
