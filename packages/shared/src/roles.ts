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

/** True when `role` may do at least everything `other` may. ROLES is ordered from most to least. */
export function atLeast(role: Role, other: Role): boolean {
  return ROLES.indexOf(role) <= ROLES.indexOf(other);
}

/** Roles a share link can give. Ownership is never handed out by a link. */
export const LINK_ROLES = ["editor", "commenter", "viewer"] as const;
export type LinkRole = (typeof LINK_ROLES)[number];
