/**
 * Where the administration screens are, each shown only with its permission (Phase 3, D7, D8). Links
 * only: every screen checks access itself. Kept out of client components.
 */
export const ADMIN_PLACES = [
  { href: "/admin/users", label: "Users", permission: "users.view" },
  { href: "/sbus", label: "SBUs", permission: "sbus.manage" },
  { href: "/admin/groups", label: "Organization groups", permission: "groups.manage" },
  { href: "/admin/item-types", label: "Item types", permission: "item-types.manage" },
  { href: "/admin/fields", label: "Custom fields", permission: "fields.manage" },
  { href: "/admin/priorities", label: "Priorities", permission: "lists.manage" },
  { href: "/admin/resolutions", label: "Resolutions", permission: "lists.manage" },
  { href: "/admin/link-types", label: "Link types", permission: "lists.manage" },
  { href: "/admin/audit", label: "Audit log", permission: "audit.view" },
  { href: "/admin/archived-projects", label: "Archived projects", permission: "projects.delete" },
  { href: "/admin/github", label: "GitHub", permission: "code-hosts.manage" },
  {
    href: "/admin/settings",
    label: "Organization settings",
    permission: "organization.manage-settings",
  },
] as const;

export function adminPlacesFor(permissions: readonly string[]) {
  const may = new Set(permissions);
  return ADMIN_PLACES.filter((place) => may.has(place.permission));
}
