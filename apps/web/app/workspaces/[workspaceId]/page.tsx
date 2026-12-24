import { getWorkspaceRole, listWorkspaceMembers } from "@mirro/db";
import { can } from "@mirro/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MembersManager } from "../../../src/accounts/MembersManager";
import { db } from "../../../src/server/context";
import { requireUser } from "../../../src/server/pages";

export default async function WorkspacePage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const user = await requireUser(`/workspaces/${workspaceId}`);
  const role = await getWorkspaceRole(db(), workspaceId, user.userId);
  if (!role) notFound();
  const members = await listWorkspaceMembers(db(), workspaceId);
  return (
    <main className="page">
      <header className="page-header">
        <h1>Members</h1>
        <Link href="/boards">Back to boards</Link>
      </header>
      <MembersManager workspaceId={workspaceId} me={user.userId} canManage={can(role, "manage")} members={members} />
    </main>
  );
}
