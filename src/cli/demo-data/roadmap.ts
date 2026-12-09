/**
 * The roadmap data `demo:seed` turns into epics and items (`docs/Roadmap.md`,
 * `docs/Feature-Walkthrough.md`): one epic per phase, with a handful of representative stories,
 * tasks and bugs under each. Phases 0-16 are complete and become 8 completed sprints; phase 17 is
 * the active sprint; phases 18-23 are backlog-only, matching what the app has actually built.
 */

export type ComponentKey =
  | "permissions"
  | "work-items"
  | "boards-sprints"
  | "workflows"
  | "search-filters"
  | "notifications"
  | "reports-dashboards";

export const COMPONENTS: ReadonlyArray<{ key: ComponentKey; name: string; description: string }> = [
  { key: "permissions", name: "Permissions & Access", description: "The permission engine, roles and restricted items." },
  { key: "work-items", name: "Work Items", description: "Item types, fields, history and the item screen." },
  { key: "boards-sprints", name: "Boards & Sprints", description: "Kanban boards, the backlog and Scrum sprints." },
  { key: "workflows", name: "Workflows", description: "Statuses, transitions and the workflow editor." },
  { key: "search-filters", name: "Search & Filters", description: "Full-text search, the filter language and saved filters." },
  { key: "notifications", name: "Notifications", description: "The notification center, watching and email delivery." },
  { key: "reports-dashboards", name: "Reports & Dashboards", description: "Personal dashboards and their gadgets." },
];

export type DemoItemType = "story" | "task" | "bug";

export type DemoItem = {
  type: DemoItemType;
  summary: string;
  component?: string;
  /** A subtask under this item, for a little hierarchy depth. */
  subtask?: string;
};

export type DemoPhase = {
  number: number;
  name: string;
  items: readonly DemoItem[];
};

export const PHASES: readonly DemoPhase[] = [
  {
    number: 0,
    name: "Project bootstrap",
    items: [
      { type: "task", summary: "Set up the Next.js App Router project with TypeScript and Tailwind CSS" },
      { type: "task", summary: "Wire up Docker Compose for PostgreSQL and the CI pipeline" },
      { type: "task", summary: "Add Vitest and Playwright test runners to the project" },
    ],
  },
  {
    number: 1,
    name: "Database foundation",
    items: [
      { type: "task", summary: "Write the database conventions: snake_case, UUID keys, TIMESTAMPTZ instants" },
      { type: "task", summary: "Build the owner and runtime database roles with least privilege", subtask: "Write tests for the runtime role's table grants" },
      { type: "task", summary: "Add the outbox table and idempotency key infrastructure" },
      { type: "bug", summary: "Fix the runtime role missing SELECT on a new sequence after migration" },
    ],
  },
  {
    number: 2,
    name: "Organization, accounts and sign-in",
    items: [
      { type: "story", summary: "Build the first-admin invitation and one-time setup link flow" },
      { type: "story", summary: "Add Argon2id password hashing and Auth.js Credentials sign-in" },
      { type: "story", summary: "Implement two-step sign-in with TOTP and recovery codes" },
      { type: "task", summary: "Add SMTP delivery for invitations and password resets" },
    ],
  },
  {
    number: 3,
    name: "App shell and look and feel",
    items: [
      { type: "story", summary: "Design the shared theme tokens for light and dark mode", component: "work-items" },
      { type: "story", summary: "Build the top bar and collapsible sidebar navigation" },
      { type: "task", summary: "Move the Phase 2 account screens onto the shared shell components" },
    ],
  },
  {
    number: 4,
    name: "SBUs, groups, projects and the permission engine",
    items: [
      { type: "story", summary: "Build the SBU model with admin and member roles", component: "permissions" },
      { type: "story", summary: "Implement the project permission engine: viewer, member, administrator", component: "permissions", subtask: "Write the permission matrix integration tests" },
      { type: "story", summary: "Add organization groups and SBU admin invitations", component: "permissions" },
      { type: "bug", summary: "Fix an SBU admin's self-granted access missing from the audit trail", component: "permissions" },
    ],
  },
  {
    number: 5,
    name: "Work items core",
    items: [
      { type: "story", summary: "Build work item types, per-project keys and standard fields", component: "work-items" },
      { type: "story", summary: "Add the Tiptap rich text description editor", component: "work-items" },
      { type: "story", summary: "Build the item screen, list view and append-only history", component: "work-items", subtask: "Write tests for the item history view" },
      { type: "task", summary: "Add restricted items and access requests", component: "work-items" },
    ],
  },
  {
    number: 6,
    name: "Workflows",
    items: [
      { type: "story", summary: "Build statuses, categories and the transition command", component: "workflows" },
      { type: "story", summary: "Add the workflow editor with draft and publish versions", component: "workflows" },
      { type: "task", summary: "Add resolutions and required-field transition rules", component: "workflows" },
    ],
  },
  {
    number: 7,
    name: "Boards",
    items: [
      { type: "story", summary: "Build the Kanban board with drag-and-drop columns", component: "boards-sprints" },
      { type: "story", summary: "Add column WIP limits and swimlanes", component: "boards-sprints" },
      { type: "task", summary: "Add quick filters to the board", component: "boards-sprints" },
      { type: "bug", summary: "Fix a rank collision when two people drag cards to the same spot at once", component: "boards-sprints" },
    ],
  },
  {
    number: 8,
    name: "Backlog and sprints",
    items: [
      { type: "story", summary: "Build the Scrum backlog with fractional rank ordering", component: "boards-sprints" },
      { type: "story", summary: "Add sprint planning, starting and completing", component: "boards-sprints", subtask: "Write tests for completing a sprint early" },
      { type: "task", summary: "Build the sprint burndown calculation", component: "boards-sprints" },
    ],
  },
  {
    number: 9,
    name: "Hierarchy, links and timeline",
    items: [
      { type: "story", summary: "Add epic, story and subtask hierarchy with epic progress", component: "work-items" },
      { type: "story", summary: "Build item links: blocks, relates to, duplicates", component: "work-items" },
      { type: "task", summary: "Add the project timeline view", component: "work-items" },
    ],
  },
  {
    number: 10,
    name: "Custom fields",
    items: [
      { type: "story", summary: "Build the custom field editor: text, select, date and more" },
      { type: "task", summary: "Add custom fields to the create and item screens" },
      { type: "task", summary: "Add custom fields to the board card and list columns" },
    ],
  },
  {
    number: 11,
    name: "Files and attachments",
    items: [
      { type: "story", summary: "Build FileStorageService with disk and S3 adapters" },
      { type: "story", summary: "Add drag-and-drop uploads with authorized downloads", subtask: "Write tests for an authorized download by a restricted viewer" },
      { type: "task", summary: "Add inline images in descriptions and comments" },
    ],
  },
  {
    number: 12,
    name: "Comments, activity and time tracking",
    items: [
      { type: "story", summary: "Build threaded comments with reactions and mentions", component: "work-items" },
      { type: "story", summary: "Add the item activity feed", component: "work-items" },
      { type: "task", summary: "Build time tracking: logging work and the remaining estimate", component: "work-items" },
      { type: "bug", summary: "Fix remaining time not clearing after the original estimate changes", component: "work-items" },
    ],
  },
  {
    number: 13,
    name: "Notifications and watching",
    items: [
      { type: "story", summary: "Build the notification center and the watch button", component: "notifications" },
      { type: "story", summary: "Add email digest delivery through the outbox", component: "notifications" },
      { type: "task", summary: "Add per-event notification preferences", component: "notifications" },
    ],
  },
  {
    number: 14,
    name: "Search, filters, saved filters and bulk edit",
    items: [
      { type: "story", summary: "Build the filter language and its SQL compiler", component: "search-filters" },
      { type: "story", summary: "Add full-text search across work items", component: "search-filters" },
      { type: "story", summary: "Build saved filters with sharing", component: "search-filters", subtask: "Write tests for a saved filter shared with a group" },
      { type: "task", summary: "Add bulk edit for multi-item changes", component: "search-filters" },
    ],
  },
  {
    number: 15,
    name: "Releases and components",
    items: [
      { type: "story", summary: "Build project components with default assignees" },
      { type: "story", summary: "Add versions with fix and affects relationships" },
      { type: "task", summary: "Build the release notes screen and the unfinished-item move job" },
    ],
  },
  {
    number: 16,
    name: "Reports and dashboards",
    items: [
      { type: "story", summary: "Build personal dashboards with configurable gadget columns", component: "reports-dashboards" },
      { type: "story", summary: "Add the sprint burndown and created-vs-resolved gadgets", component: "reports-dashboards" },
      { type: "task", summary: "Add the count-by-field and activity gadgets", component: "reports-dashboards", subtask: "Write tests for the count-by-field pie and bar views" },
    ],
  },
  {
    number: 17,
    name: "Home and profiles",
    items: [
      { type: "story", summary: "Build the personalized home screen" },
      { type: "story", summary: "Add user profile pages with activity history" },
      { type: "task", summary: "Build the \"assigned to me\" home widget" },
      { type: "task", summary: "Add recently viewed items to the home screen" },
      { type: "task", summary: "Polish keyboard navigation across the home screen" },
      { type: "bug", summary: "Fix the home screen not refreshing after a live update" },
    ],
  },
  {
    number: 18,
    name: "Moving, cloning, archiving, trash and deleting",
    items: [
      { type: "task", summary: "Design the cross-project and cross-SBU move command" },
      { type: "task", summary: "Plan trash and restore for deleted items" },
    ],
  },
  {
    number: 19,
    name: "Import and export: CSV",
    items: [{ type: "task", summary: "Design the CSV export column mapping" }],
  },
  {
    number: 20,
    name: "Hardening",
    items: [
      { type: "task", summary: "Plan the audit log viewer screen" },
      { type: "task", summary: "Research a backup and retention strategy" },
    ],
  },
  {
    number: 21,
    name: "Full end-to-end and load validation",
    items: [{ type: "task", summary: "Plan the canonical scenario end-to-end test" }],
  },
  {
    number: 22,
    name: "Installation and release",
    items: [{ type: "task", summary: "Draft the production Docker Compose and AWS guide" }],
  },
  {
    number: 23,
    name: "Jira import",
    items: [{ type: "task", summary: "Research a Jira CSV and API import mapping" }],
  },
];

/** The 8 completed sprints, 2 phases each except the first (Phases 0-16, in order). */
export const COMPLETED_SPRINT_GROUPS: readonly (readonly number[])[] = [
  [0, 1, 2],
  [3, 4],
  [5, 6],
  [7, 8],
  [9, 10],
  [11, 12],
  [13, 14],
  [15, 16],
];

export const ACTIVE_PHASE = 17;
export const BACKLOG_PHASES = [18, 19, 20, 21, 22, 23] as const;
