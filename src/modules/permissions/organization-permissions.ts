export const ORGANIZATION_PERMISSIONS = [
  "organization.manage-settings",
  "organization.manage-admins",
  "users.view",
  "users.invite",
  "users.manage",
  "sbus.manage",
  "groups.manage",
  "item-types.manage",
  "fields.manage",
  // Priorities, resolutions and link types (Phase 20 D2).
  "lists.manage",
  // Every audit event in the organization (Phase 20 D8).
  "audit.view",
  // Deleting an archived project for good, without access to its items (Phase 18 C3).
  "projects.delete",
  // Connecting GitHub repositories to projects, without access to their items (Phase 23 D6).
  "code-hosts.manage",
] as const;

export type OrganizationPermission = (typeof ORGANIZATION_PERMISSIONS)[number];
export type OrganizationRole = "admin";

/** The only place that says what a role allows. */
const ROLE_PERMISSIONS: Record<OrganizationRole, readonly OrganizationPermission[]> = {
  admin: ORGANIZATION_PERMISSIONS,
};

export function permissionsForRoles(roles: readonly OrganizationRole[]): Set<OrganizationPermission> {
  return new Set(roles.flatMap((role) => ROLE_PERMISSIONS[role]));
}
