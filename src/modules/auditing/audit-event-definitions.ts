import { z } from "zod";

import {
  ADJUSTABLE_ROLES,
  PROJECT_PERMISSIONS,
  PROJECT_ROLES,
  PROJECT_TEMPLATES,
} from "@/modules/permissions/project-permissions";
import { FIELD_TYPES } from "@/modules/fields/field-rules";
import { BULK_FIELD_NAMES } from "@/modules/filters/saved-filter-rules";
import { COMPLETION_DESTINATIONS } from "@/modules/sprints/sprint-rules";
import { ITEM_LEVELS } from "@/modules/work-items/item-rules";
import { GLOBAL_LISTS } from "@/modules/work-items/list-rules";

const none = z.strictObject({});
const person = z.strictObject({ userId: z.uuid() });
const role = z.enum(PROJECT_ROLES).nullable();
const codes = z.array(z.enum(PROJECT_PERMISSIONS));
const ids = z.array(z.uuid()).max(200);
const count = z.number().int().nonnegative();
const projectKey = z.string().regex(/^[A-Z]{2,10}$/);
/** Who a restriction lets in, as IDs (Phase 5 D27). */
const restriction = z.strictObject({ userIds: ids, groupIds: ids });

/**
 * Every audit event and the details it may hold: IDs and small values only (Phase 1 D7).
 * Never names, titles, summaries, descriptions, comments, passwords, tokens or secrets.
 * Later phases add their events here.
 */
export const auditEventDefinitions = {
  "organization.created": none,
  "organization.name-changed": none,
  "organization.two-step-required": none,
  "organization.two-step-optional": none,
  // Phase 11 D7, D25: sizes in megabytes.
  "organization.upload-limit-changed": z.strictObject({
    from: z.number().int().min(1).max(500),
    to: z.number().int().min(1).max(500),
  }),
  // Phase 13 D25: IANA time zone names, for due date reminders.
  "organization.time-zone-changed": z.strictObject({
    from: z.string().min(1).max(64),
    to: z.string().min(1).max(64),
  }),
  // Phase 11 D10, D25: the item (absent for a create-form upload) and nothing about the file.
  "files.infected-refused": z.strictObject({ itemId: z.uuid().nullable(), projectId: z.uuid() }),
  "organization.admin-added": none,
  "organization.admin-removed": none,
  "auth.signed-in": z.strictObject({ twoStep: z.enum(["none", "code", "recovery-code"]) }),
  "auth.sign-in-failed": z.strictObject({ reason: z.enum(["password", "code"]) }),
  "auth.locked": none,
  "auth.unlocked": none,
  "auth.signed-out": none,
  "auth.sessions-ended": none,
  "auth.reset-requested": none,
  "auth.password-changed": none,
  "auth.password-reset": none,
  "auth.two-step-enabled": none,
  "auth.two-step-removed": none,
  "auth.recovery-codes-replaced": none,
  "users.invited": none,
  "users.invitation-accepted": none,
  "users.link-created": z.strictObject({
    purpose: z.enum(["invitation", "reset"]),
    delivery: z.enum(["email", "shown", "command"]),
  }),
  "users.name-changed": none,
  // Profile title and photo (Phase 17 D20). Who and whose only, never the title or the file.
  "users.title-changed": none,
  "users.photo-changed": none,
  "users.title-removed": none,
  "users.photo-removed": none,
  "users.email-changed": none,
  "users.deactivated": none,
  "users.reactivated": none,
  "users.anonymized": none,
  "sbus.created": none,
  "sbus.renamed": none,
  "sbus.member-added": person,
  "sbus.member-removed": person,
  "sbus.admin-added": person,
  "sbus.admin-removed": person,
  "sbus.access-self-granted": z.strictObject({ role: z.enum(["member", "admin"]) }),
  "groups.created": none,
  "groups.renamed": none,
  "groups.deleted": none,
  "groups.member-added": person,
  "groups.member-removed": person,
  "groups.access-self-granted": none,
  "projects.created": z.strictObject({ template: z.enum(PROJECT_TEMPLATES) }),
  "projects.updated": none,
  "projects.access-changed": z.strictObject({
    principalType: z.enum(["user", "group", "sbu"]),
    principalId: z.uuid(),
    before: role,
    after: role,
  }),
  "projects.role-changed": z.strictObject({
    role: z.enum(ADJUSTABLE_ROLES),
    added: codes,
    removed: codes,
  }),
  // Phase 20 D6: the global lists, by ID only.
  "lists.created": z.strictObject({ list: z.enum(GLOBAL_LISTS) }),
  "lists.changed": z.strictObject({ list: z.enum(GLOBAL_LISTS) }),
  "lists.reordered": z.strictObject({ list: z.enum(GLOBAL_LISTS) }),
  "lists.default-changed": z.strictObject({ list: z.enum(GLOBAL_LISTS) }),
  "lists.archived": z.strictObject({ list: z.enum(GLOBAL_LISTS) }),
  "lists.restored": z.strictObject({ list: z.enum(GLOBAL_LISTS) }),
  "item-types.created": z.strictObject({ level: z.enum(ITEM_LEVELS) }),
  "item-types.changed": none,
  "projects.item-types-changed": z.strictObject({ added: ids, removed: ids }),
  // Work items (Phase 5 D27). Field edits are in item history, not here.
  "items.restricted": restriction,
  "items.restriction-changed": restriction,
  "items.restriction-removed": none,
  "items.restriction-removed-by-admin": z.strictObject({ reporterUserId: z.uuid() }),
  "items.access-requested": none,
  "items.access-request-dismissed": person,
  "items.access-request-granted": person,
  // Workflows (Phase 6 D16): counts and IDs only, never status names.
  "workflows.published": z.strictObject({
    version: count,
    statusesAdded: count,
    statusesChanged: count,
    statusesRemoved: count,
    transitionsAdded: count,
    transitionsRemoved: count,
    jobId: z.uuid().nullable(),
  }),
  "workflows.status-move-finished": z.strictObject({
    version: count,
    moved: count,
    resolutionsChanged: count,
  }),
  "workflows.status-move-restarted": z.strictObject({ jobId: z.uuid() }),
  // Boards (Phase 7 D6): counts only, never column or status names.
  "boards.updated": z.strictObject({
    columnsAdded: count,
    columnsRemoved: count,
    columnsKept: count,
    statusesOffBoard: count,
    backlogEnabled: z.boolean().optional(),
  }),
  // Sprints (Phase 8 D20): the sprint is the target; counts and IDs only, never names or goals.
  "sprints.started": none,
  "sprints.completed": z.strictObject({
    itemsMoved: count,
    destination: z.enum(COMPLETION_DESTINATIONS),
    nextSprintId: z.uuid().nullable(),
  }),
  "sprints.deleted": z.strictObject({ itemsMoved: count }),
  // Custom fields (Phase 10 D20): the field is the target; its type and IDs only, never names, help
  // text, option names or values.
  "fields.created": z.strictObject({ type: z.enum(FIELD_TYPES) }),
  "fields.changed": none,
  "fields.options-changed": z.strictObject({ added: ids, renamed: ids, retired: ids, restored: ids, reordered: z.boolean() }),
  "fields.retired": none,
  "fields.restored": none,
  "projects.fields-changed": z.strictObject({
    itemTypeId: z.uuid(),
    added: ids,
    removed: ids,
    required: ids,
    reordered: z.boolean(),
  }),
  "boards.card-fields-changed": z.strictObject({ fieldIds: ids }),
  // Comments and time tracking (Phase 12 D21): one person acting on another's words or time. The
  // comment or log is the target; IDs only, never text, notes or durations.
  "comments.deleted-by-admin": z.strictObject({ itemId: z.uuid(), authorUserId: z.uuid() }),
  "time-tracking.log-corrected-by-admin": z.strictObject({
    itemId: z.uuid(),
    loggedByUserId: z.uuid(),
    removed: z.boolean(),
  }),
  // Search and bulk edit (Phase 14 D12, D27): the job is the target; counts, IDs and field kinds
  // only, never filter text, values or names.
  "organization.search-language-changed": z.strictObject({ from: z.enum(["english", "simple"]), to: z.enum(["english", "simple"]) }),
  "items.bulk-edit-started": z.strictObject({
    count,
    projectIds: ids,
    fields: z.array(z.enum(BULK_FIELD_NAMES)).max(10),
  }),
  // Releases and components (Phase 15 D27): the version or component is the target; IDs only,
  // never names or descriptions.
  "versions.released": z.strictObject({
    moveTo: z.uuid().nullable(),
    jobId: z.uuid().nullable(),
  }),
  "versions.unreleased": none,
  "versions.archived": none,
  "versions.unarchived": none,
  "versions.deleted": none,
  "components.deleted": none,
  // Phase 18 D24: IDs, keys and counts only, never summaries, descriptions or comments.
  "projects.archived": none,
  "projects.restored": none,
  "projects.key-changed": z.strictObject({ from: projectKey, to: projectKey }),
  "projects.deleted": z.strictObject({ key: projectKey, items: count }),
  "items.cloned": z.strictObject({ sourceItemId: z.uuid(), toProjectId: z.uuid(), subtasks: count, links: count }),
  "items.moved": z.strictObject({
    fromProjectId: z.uuid(),
    toProjectId: z.uuid(),
    fromKey: z.string().max(40),
    toKey: z.string().max(40),
    subtasks: count,
  }),
  "items.deleted": z.strictObject({ subtasks: count }),
  "items.restored": z.strictObject({ subtasks: count }),
  "items.purged": z.strictObject({ projectId: z.uuid(), items: count }),
  // Phase 19 D21: counts, keys and column names only, never filter text or cell values.
  "items.exported": z.strictObject({ rows: count, columns: z.array(z.string().max(80)).max(20) }),
  "imports.started": z.strictObject({ projectId: z.uuid(), rows: count }),
  "imports.completed": z.strictObject({ projectId: z.uuid(), created: count, failed: count }),
  "imports.cancelled": z.strictObject({ projectId: z.uuid(), created: count }),
  // Phase 20 D11: the number of rows and which filters were set, never their values.
  "auditing.exported": z.strictObject({
    rows: count,
    filters: z.array(z.enum(["from", "to", "kind", "actor", "target", "sbu"])).max(6),
    scope: z.enum(["organization", "sbu"]),
  }),
  // Phase 23 D26: IDs only, never secrets, tokens, commit messages or titles.
  "code-hosts.repository-connected": z.strictObject({ projectId: z.uuid() }),
  "code-hosts.repository-disconnected": z.strictObject({ projectId: z.uuid() }),
  "code-hosts.sync-requested": none,
  "code-hosts.refresh-requested": none,
  "code-hosts.installation-added": none,
  "code-hosts.installation-removed": none,
} as const;

export type AuditEventName = keyof typeof auditEventDefinitions;
export type AuditDetails<E extends AuditEventName> = z.infer<(typeof auditEventDefinitions)[E]>;

export function parseAuditDetails(event: string, details: unknown): Record<string, unknown> {
  if (!Object.hasOwn(auditEventDefinitions, event)) throw new Error("Unknown audit event");
  return auditEventDefinitions[event as AuditEventName].parse(details);
}
