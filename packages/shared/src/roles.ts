export const ROLES = ["owner", "editor", "commenter", "viewer"] as const;
export type Role = (typeof ROLES)[number];
export type Permission = "read" | "comment" | "edit" | "manage";

const PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ["read", "comment", "edit", "manage"],
  editor: ["read", "comment", "edit"],
  commenter: ["read", "comment"],
  viewer: ["read"],
};

/** The single place that decides what a role may do. */
export function can(role: Role, permission: Permission): boolean {
  return PERMISSIONS[role].includes(permission);
}
