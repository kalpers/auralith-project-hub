/**
 * Project permissions (12.2, Phase 4 D16), roles (12.3, D17, D18) and who may hold which role (1.4,
 * D19). The only place that says what a role allows. Rules here need no database.
 */
export const PROJECT_PERMISSIONS = [
  "project.browse",
  "items.create",
  "items.edit",
  "items.transition",
  "items.assign",
  "items.be-assigned",
  "items.comment",
  "items.attach",
  "items.log-work",
  "items.delete",
  "sprints.manage",
  "releases.manage",
  "project.administer",
] as const;

export type ProjectPermission = (typeof PROJECT_PERMISSIONS)[number];

export const PROJECT_ROLES = ["viewer", "member", "administrator"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

/** Roles whose permissions a project admin may adjust. Administrator always holds everything (D18). */
export const ADJUSTABLE_ROLES = ["viewer", "member"] as const;
export type AdjustableRole = (typeof ADJUSTABLE_ROLES)[number];

/** Every role includes browse, so it is never stored or offered (D16). */
export type StoredPermission = Exclude<ProjectPermission, "project.browse">;

/** What each adjustable role may be given, besides browse (D18). */
export const ROLE_OPTIONS: Record<AdjustableRole, readonly StoredPermission[]> = {
  viewer: ["items.comment"],
  member: PROJECT_PERMISSIONS.filter(
    (permission): permission is StoredPermission =>
      permission !== "project.browse" && permission !== "project.administer",
  ),
};

/** What a new project's roles hold, besides browse (D17). */
export const ROLE_DEFAULTS: Record<AdjustableRole, readonly StoredPermission[]> = {
  viewer: [],
  member: [
    "items.create",
    "items.edit",
    "items.transition",
    "items.assign",
    "items.be-assigned",
    "items.comment",
    "items.attach",
    "items.log-work",
  ],
};

export function mayAdjust(role: AdjustableRole, permissions: readonly string[]): boolean {
  const allowed = new Set<string>(ROLE_OPTIONS[role]);
  return permissions.every((permission) => allowed.has(permission));
}

/** Everything a role gives, given the project's adjusted permissions for that role. */
export function roleGives(
  role: ProjectRole,
  stored: readonly StoredPermission[],
): Set<ProjectPermission> {
  if (role === "administrator") return new Set(PROJECT_PERMISSIONS);
  return new Set(["project.browse", ...stored]);
}

export type ProjectPrincipal =
  | { type: "user"; id: string }
  | { type: "group"; id: string }
  | { type: "sbu"; id: string };

/**
 * Whether a principal may hold a role on a project. Another SBU gets Viewer or Member only (1.4).
 * Which groups may be granted needs the database, so the command checks that.
 */
export function mayHoldRole(
  project: { sbuId: string },
  principal: ProjectPrincipal,
  role: ProjectRole,
): boolean {
  if (principal.type === "sbu" && principal.id !== project.sbuId) return role !== "administrator";
  return true;
}

/** Keys are 2 to 10 letters A to Z, entered in any case (1.2, D10). */
export function normalizeKey(input: string): string | null {
  const key = input.trim().toUpperCase();
  return /^[A-Z]{2,10}$/.test(key) ? key : null;
}

/** A key suggested from a name: the first letters of its words, or its first letters. */
export function suggestKey(name: string): string {
  const words = name
    .normalize("NFKD")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean);
  const initials = words.map((word) => word[0]).join("");
  const key = initials.length >= 2 ? initials : (words[0] ?? "");
  return key.slice(0, 10);
}

export const PROJECT_COLORS = [
  "teal",
  "green",
  "olive",
  "ochre",
  "rust",
  "rose",
  "plum",
  "slate",
] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

export const PROJECT_TEMPLATES = ["scrum", "kanban", "basic"] as const;
export type ProjectTemplate = (typeof PROJECT_TEMPLATES)[number];

/** What a project's estimates count (5.5, Phase 8 D15). Changing it converts nothing. */
export const ESTIMATE_UNITS = ["points", "hours"] as const;
export type EstimateUnit = (typeof ESTIMATE_UNITS)[number];
