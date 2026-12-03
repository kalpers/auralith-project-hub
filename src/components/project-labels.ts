import type {
  EstimateUnit,
  ProjectPermission,
  ProjectRole,
  ProjectTemplate,
} from "@/modules/permissions/project-permissions";

/** Words for permissions, roles and templates on screens. Our own wording. */
export const PERMISSION_LABELS: Record<ProjectPermission, string> = {
  "project.browse": "Browse the project",
  "items.create": "Create items",
  "items.edit": "Edit items",
  "items.transition": "Change status",
  "items.assign": "Assign items",
  "items.be-assigned": "Be assigned items",
  "items.comment": "Comment",
  "items.attach": "Attach files",
  "items.log-work": "Log work",
  "items.delete": "Delete items",
  "sprints.manage": "Manage sprints",
  "releases.manage": "Manage releases",
  "project.administer": "Administer the project",
};

export const ROLE_LABELS: Record<ProjectRole, string> = {
  viewer: "Viewer",
  member: "Member",
  administrator: "Administrator",
};

export const TEMPLATE_LABELS: Record<ProjectTemplate, { name: string; hint: string }> = {
  scrum: { name: "Scrum", hint: "A board, a backlog and sprints" },
  kanban: { name: "Kanban", hint: "A board without sprints" },
  basic: { name: "Basic", hint: "A list of items only" },
};

/** How estimates are counted (5.5, Phase 8 D15). */
export const ESTIMATE_UNIT_LABELS: Record<EstimateUnit, string> = {
  points: "Story points",
  hours: "Hours",
};
