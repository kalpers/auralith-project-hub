import type { DemoPhase } from "./roadmap";

export type KnowledgeHubComponentKey =
  | "access"
  | "content"
  | "collaboration"
  | "editor"
  | "discovery"
  | "administration"
  | "platform";

export const KNOWLEDGE_HUB_COMPONENTS: ReadonlyArray<{
  key: KnowledgeHubComponentKey;
  name: string;
  description: string;
}> = [
  { key: "access", name: "Spaces & Permissions", description: "SBUs, spaces, groups and content access rules." },
  { key: "content", name: "Pages & Versions", description: "Page trees, publishing, versions and lifecycle operations." },
  { key: "collaboration", name: "Collaboration", description: "Shared drafts, presence, comments and notifications." },
  { key: "editor", name: "Editor & Files", description: "Rich content editing, media and file storage." },
  { key: "discovery", name: "Search & Home", description: "Search, labels, templates, tasks and personalized home." },
  { key: "administration", name: "Administration", description: "Accounts, audit, retention and organization settings." },
  { key: "platform", name: "Platform & Operations", description: "Infrastructure, testing, backups and release packaging." },
];

export const KNOWLEDGE_HUB_PHASES: readonly DemoPhase[] = [
  {
    number: 0,
    name: "Project bootstrap",
    items: [
      { type: "task", summary: "Bootstrap the Next.js web process and collaboration process", component: "platform" },
      { type: "task", summary: "Add PostgreSQL, TypeScript, lint and test tooling", component: "platform" },
      { type: "task", summary: "Create local development and continuous integration workflows", component: "platform" },
    ],
  },
  {
    number: 1,
    name: "Database foundation",
    items: [
      { type: "task", summary: "Establish UUID, TIMESTAMPTZ and snake_case database conventions", component: "platform" },
      { type: "task", summary: "Build transaction, outbox and idempotency infrastructure", component: "platform" },
      { type: "task", summary: "Add append-only audit records and database seeds", component: "administration" },
      { type: "bug", summary: "Prevent retries from applying the same critical command twice", component: "platform" },
    ],
  },
  {
    number: 2,
    name: "Organization, accounts and sign-in",
    items: [
      { type: "story", summary: "Create the first administrator through a one-time setup command", component: "administration" },
      { type: "story", summary: "Invite users and support secure password reset links", component: "administration" },
      { type: "story", summary: "Add authenticator-based two-step sign-in and recovery codes", component: "administration" },
      { type: "task", summary: "Deliver account email through the transactional outbox", component: "platform" },
    ],
  },
  {
    number: 3,
    name: "SBUs, groups, spaces and permissions",
    items: [
      { type: "story", summary: "Create SBU, company-wide and personal spaces", component: "access" },
      { type: "story", summary: "Manage organization and SBU groups", component: "access" },
      { type: "story", summary: "Centralize space grants and permission checks", component: "access", subtask: "Cover every actor in the permission matrix" },
      { type: "bug", summary: "Hide inaccessible spaces from organization administrators", component: "access" },
    ],
  },
  {
    number: 4,
    name: "Pages and tree",
    items: [
      { type: "story", summary: "Create, nest and publish pages in a space", component: "content" },
      { type: "story", summary: "Move and copy pages within a page tree", component: "content" },
      { type: "story", summary: "Add inherited view restrictions and page edit restrictions", component: "access" },
      { type: "task", summary: "Implement trash, restore and stable page-ID links", component: "content" },
    ],
  },
  {
    number: 5,
    name: "Live editing",
    items: [
      { type: "story", summary: "Synchronize shared page drafts with Yjs and Hocuspocus", component: "collaboration" },
      { type: "story", summary: "Show collaborator initials, cursors and reconnect status", component: "collaboration" },
      { type: "task", summary: "Disconnect editors immediately when access is removed", component: "access" },
      { type: "bug", summary: "Refuse unsynced edits after a permission change", component: "collaboration" },
    ],
  },
  {
    number: 6,
    name: "Full editor",
    items: [
      { type: "story", summary: "Add rich text, lists, tables, panels and columns", component: "editor" },
      { type: "story", summary: "Add tasks, mentions, emoji and the slash menu", component: "editor" },
      { type: "story", summary: "Render code blocks and Mermaid diagrams safely", component: "editor" },
      { type: "task", summary: "Sanitize pasted content and reject raw HTML", component: "editor" },
    ],
  },
  {
    number: 7,
    name: "Files and storage",
    items: [
      { type: "story", summary: "Build local disk and S3 file storage adapters", component: "editor" },
      { type: "story", summary: "Upload versioned files and media to pages", component: "editor" },
      { type: "task", summary: "Authorize every file preview and download", component: "access", subtask: "Test hidden-page file downloads" },
      { type: "bug", summary: "Force risky file types to download instead of running", component: "editor" },
    ],
  },
  {
    number: 8,
    name: "Versions",
    items: [
      { type: "story", summary: "Write an immutable version on every page publish", component: "content" },
      { type: "story", summary: "Compare any two page versions", component: "content" },
      { type: "story", summary: "Restore old content as a new version", component: "content" },
      { type: "task", summary: "Remove a sensitive non-current version with an audit record", component: "administration" },
    ],
  },
  {
    number: 9,
    name: "Notifications, sharing and watching",
    items: [
      { type: "story", summary: "Watch pages and spaces for published changes", component: "collaboration" },
      { type: "story", summary: "Share page links with access-aware guidance", component: "collaboration" },
      { type: "story", summary: "Deliver in-app and email notifications after commit", component: "collaboration" },
      { type: "task", summary: "Recheck access before delivering each notification", component: "access" },
    ],
  },
  {
    number: 10,
    name: "Comments",
    items: [
      { type: "story", summary: "Add page and inline comment threads with replies", component: "collaboration" },
      { type: "story", summary: "Resolve, reopen and react to comments", component: "collaboration" },
      { type: "task", summary: "Keep detached inline comments when selected text is removed", component: "collaboration" },
      { type: "bug", summary: "Hide draft comments from users without edit access", component: "access" },
    ],
  },
  {
    number: 11,
    name: "Search, labels, favorites and recent",
    items: [
      { type: "story", summary: "Search published pages, comments, labels and filenames", component: "discovery" },
      { type: "story", summary: "Filter results by SBU, space, author and verification status", component: "discovery" },
      { type: "story", summary: "Add quick find, favorites and recently viewed pages", component: "discovery" },
      { type: "task", summary: "Filter every search result through page access", component: "access" },
    ],
  },
  {
    number: 12,
    name: "Templates and macros",
    items: [
      { type: "story", summary: "Create organization, SBU and space page templates", component: "discovery" },
      { type: "story", summary: "Ship ten original starter templates", component: "discovery" },
      { type: "story", summary: "Add table of contents, child pages and include-page macros", component: "editor" },
      { type: "task", summary: "Filter macro output by what each reader can view", component: "access" },
    ],
  },
  {
    number: 13,
    name: "Verification, tasks, home and profiles",
    items: [
      { type: "story", summary: "Verify pages with owners and valid-to dates", component: "content" },
      { type: "story", summary: "Collect assigned editor tasks under My tasks", component: "discovery" },
      { type: "story", summary: "Build personalized home sections for drafts and watched updates", component: "discovery" },
      { type: "task", summary: "Show profiles with only activity the viewer can access", component: "access" },
    ],
  },
  {
    number: 14,
    name: "Cross-space lifecycle operations",
    items: [
      { type: "story", summary: "Move page trees across spaces and SBUs", component: "content" },
      { type: "story", summary: "Copy spaces through receiving-SBU approval", component: "content" },
      { type: "story", summary: "Archive and permanently delete spaces in background batches", component: "content" },
      { type: "task", summary: "Preserve restrictions during cross-space moves", component: "access", subtask: "Test a restricted child page during a move" },
    ],
  },
  {
    number: 15,
    name: "Import and export",
    items: [
      { type: "story", summary: "Export authorized page trees to PDF", component: "content" },
      { type: "story", summary: "Export pages and files as Markdown", component: "content" },
      { type: "story", summary: "Import Markdown files and ZIP archives", component: "content" },
      { type: "task", summary: "Run import and export work in bounded worker threads", component: "platform" },
    ],
  },
  {
    number: 16,
    name: "Look, feel and accessibility",
    items: [
      { type: "story", summary: "Build the original Auralith navigation shell and page layout", component: "platform" },
      { type: "story", summary: "Add light, dark and device appearance modes", component: "platform" },
      { type: "task", summary: "Meet WCAG 2.2 A and AA checks across every screen", component: "platform" },
      { type: "bug", summary: "Keep page content readable in dark mode and print", component: "editor" },
    ],
  },
  {
    number: 17,
    name: "Hardening and backups",
    items: [
      { type: "story", summary: "Build access-aware organization and SBU audit viewers", component: "administration" },
      { type: "story", summary: "Add retention settings and automatic trash cleanup", component: "administration" },
      { type: "task", summary: "Add rate limits, CSP and security headers", component: "platform" },
      { type: "task", summary: "Back up and restore the database and files together", component: "platform", subtask: "Verify checksums before every restore" },
    ],
  },
  {
    number: 18,
    name: "End-to-end and load validation",
    items: [
      { type: "story", summary: "Automate the canonical multi-SBU knowledge workflow", component: "platform" },
      { type: "task", summary: "Validate twelve concurrent editors in real browsers", component: "collaboration" },
      { type: "task", summary: "Run a reproducible 100-user load test", component: "platform" },
      { type: "bug", summary: "Reduce the page screen load time below the performance goal", component: "platform" },
    ],
  },
  {
    number: 19,
    name: "Installation and release",
    items: [
      { type: "task", summary: "Prepare production Docker Compose packaging", component: "platform" },
      { type: "task", summary: "Write the EC2, RDS and S3 deployment guide", component: "platform" },
      { type: "task", summary: "Measure load again with the driver on a separate machine", component: "platform" },
      { type: "task", summary: "Publish contributor documentation for the v1 repository", component: "platform" },
    ],
  },
  {
    number: 20,
    name: "Confluence import",
    items: [
      { type: "story", summary: "Map Confluence spaces, pages and attachments into Auralith", component: "content" },
      { type: "task", summary: "Design resumable import batches and error reporting", component: "platform" },
      { type: "task", summary: "Preserve page relationships without importing hidden content", component: "access" },
    ],
  },
];

export const KNOWLEDGE_HUB_COMPLETED_SPRINT_GROUPS: readonly (readonly number[])[] = [
  [0, 1, 2],
  [3, 4],
  [5, 6],
  [7, 8],
  [9, 10],
  [11, 12],
  [13, 14],
  [15, 16],
  [17, 18],
];

export const KNOWLEDGE_HUB_BACKLOG_PHASES = [19, 20] as const;
