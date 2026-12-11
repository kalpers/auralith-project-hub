# Feature Walkthrough

The Jira-style features to review with the owner, one area at a time. All 18 areas were approved by the owner as recommended, 2026-12-02.

Each area below lists proposed decisions with IDs (such as 4.3), which later plans and tests refer to. The sections below the table hold the approved decisions. Where they differ from the table, the sections win.

| Area | Proposed v1 | Proposed Later | Approved |
|---|---|---|---|
| 1. Projects and SBUs | Projects in SBUs, project keys, leads, components, share with another SBU, archive, project templates (Scrum, Kanban, Basic) | Personal projects, cross-project programs | Yes, 2026-12-02 |
| 2. Work items | Types (epic, story, task, bug, subtask), keys, standard fields, description editor, subtasks, links between items, clone, watchers, labels | Item templates, checklists | Yes, 2026-12-02 |
| 3. Workflows | Statuses in three categories, transitions, workflow editor, transition rules, resolutions, starter workflows | Per-type workflows, transition screens, approvals | Yes, 2026-12-02 |
| 4. Boards | Kanban and Scrum boards, columns mapped to statuses, drag and drop, limits per column, swimlanes, quick filters, live updates | Boards across several projects, card layout settings | Yes, 2026-12-02 |
| 5. Backlog and sprints | Ranked backlog, sprint planning, start and complete sprint, sprint goal, carry-over, estimates in story points or hours | Parallel sprints, capacity planning | Yes, 2026-12-02 |
| 6. Hierarchy and timeline | Epic to item to subtask, epic progress, timeline view of epics with dates and dependencies | Levels above epic, cross-project plans | Yes, 2026-12-02 |
| 7. Custom fields | Field types, per-project fields, required fields, field order on the item screen | Calculated fields, cascading selects | Yes, 2026-12-02 |
| 8. Search and filters | Filter builder, a text filter language, saved and shared filters, bulk edit, list view with chosen columns | Filter subscriptions by email | Yes, 2026-12-02 |
| 9. Comments, history and time | Comments with replies, mentions and reactions, full change history, activity, work logs and time remaining | Comment visibility limited to a role | Yes, 2026-12-02 |
| 10. Files | Attachments on items with previews, paste images into descriptions | Search inside files | Yes, 2026-12-02 |
| 11. Notifications and watching | Watch items, in-app and email, per-person choices, mentions, due-date reminders | Digests, chat integrations | Yes, 2026-12-02 |
| 12. Permissions | Groups, project roles, project permissions, restricted items, access requests | Shared permission schemes, inspection tool | Yes, 2026-12-02 |
| 13. Releases and components | Versions with dates, fix version and affects version, release and archive, release notes | Release approvals, deployment tracking | Yes, 2026-12-02 |
| 14. Reports and dashboards | Burndown, velocity, sprint report, cumulative flow, created vs resolved; dashboards with gadgets | Custom report builder, chart export | Yes, 2026-12-02 |
| 15. Home and profiles | Your work: assigned, reported, watched, recent; profiles | Personal analytics | Yes, 2026-12-02 |
| 16. Administration | Users, groups, password reset, two-step, audit log, settings, global lists (types, priorities, resolutions) | SSO, automation rules | Yes, 2026-12-02 |
| 17. Import and export | CSV export of filter results, CSV import into a project | Excel export, backups in the app | Yes, 2026-12-02 |
| 18. Other | Plain links to Knowledge Hub pages | Knowledge Hub integration, code host integration, public API and webhooks, AI features (service desk, forms and goals: No) | Yes, 2026-12-02 |

## Area 1: Projects and SBUs

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 1.1 | Only SBU admins create projects in their SBU. |
| 1.2 | Each project has a name, a unique key of 2 to 10 capital letters (such as `WEB`), a lead, a description and an avatar color. |
| 1.3 | A new project starts from a template: Scrum (board, backlog, sprints), Kanban (board, no sprints) or Basic (list only). The template sets the workflow, item types and board; changing the template later doesn't change existing projects. |
| 1.4 | Projects can be shared with another SBU with Viewer or Member access, chosen per share. |
| 1.5 | Components group items within a project, each with an optional default assignee. |
| 1.6 | A project is archived first (read only, hidden from pickers). Only an organization admin can permanently delete it, without gaining access to its items. |
| 1.7 | A project's key can be changed. Old keys keep working as redirects. |
| 1.8 | Personal projects come later. |

## Area 2: Work items

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 2.1 | Item types: Epic, Story, Task, Bug and Subtask. Organization admins can add types; each project chooses which it uses. |
| 2.2 | Each item gets the next number in its project, shown as `KEY-123`. Numbers are never reused. |
| 2.3 | Standard fields: summary, description, type, status, priority, assignee, reporter, labels, components, fix versions, due date, estimate, parent, created and updated. |
| 2.4 | Descriptions use the rich editor: headings, lists, tables, code, links, images, mentions and task checkboxes. No raw HTML or scripts. |
| 2.5 | Subtasks belong to one parent and stay in its project. |
| 2.6 | Items link to each other: blocks / is blocked by, relates to, duplicates / is duplicated by, clones / is cloned from. Links to items the reader can't see are hidden. |
| 2.7 | Cloning copies the summary, description, fields and optionally subtasks and links, never comments, history or work logs. |
| 2.8 | An item can move to another project. It gets a new key there, its old key redirects, and fields the new project doesn't use are listed for the mover before confirming. |
| 2.9 | Two people editing the same field at once: the second save is refused with a clear message and the current value. Different fields save independently. |
| 2.10 | Deleting an item needs delete permission and confirmation. Deleted items go to a project trash for 30 days. |

## Area 3: Workflows

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 3.1 | Every status belongs to one category: To do, In progress or Done. Boards, reports and progress use the categories. |
| 3.2 | One workflow per project, made from a starter: Basic (To do, In progress, Done) or Software (Backlog, Selected, In progress, In review, Done). |
| 3.3 | Project admins edit the workflow in a visual editor: add, rename and remove statuses and transitions. Removing a status that items use asks where to move them. |
| 3.4 | Transitions can allow any status to move to a target ("from any"). |
| 3.5 | Transition rules in v1: who may make it (a project permission or role) and which fields must be filled (such as resolution). |
| 3.6 | Moving into a Done status sets a resolution (Done, Won't do, Duplicate, Cannot reproduce); moving out clears it. |
| 3.7 | Workflow changes apply to existing items at once. A change is a version of the workflow and is audited. |

## Area 4: Boards

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 4.1 | Each project has one board in v1, Scrum or Kanban from its template. |
| 4.2 | Columns map to one or more statuses. Dragging a card to a column makes the transition; if it isn't allowed, the card returns with the reason. |
| 4.3 | Kanban columns can have a limit; a column over its limit is highlighted but not blocked. |
| 4.4 | Swimlanes by none, assignee, epic or priority. |
| 4.5 | Quick filters: only mine, recently updated, and saved filters chosen by the project admin. |
| 4.6 | Other people's moves and edits appear on an open board within a couple of seconds, without reloading. |
| 4.7 | A Kanban board hides Done items older than 14 days by default. |
| 4.8 | On phones, boards can be read and cards moved through a status menu instead of dragging. |

## Area 5: Backlog and sprints

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 5.1 | Scrum projects have a backlog ranked by dragging. Subtasks follow their parent. |
| 5.2 | Sprints have a name, goal, start and end date. Several can be planned; one is active per project in v1. |
| 5.3 | Starting a sprint needs the Manage sprints permission. |
| 5.4 | Completing a sprint moves unfinished items to the backlog or the next sprint, chosen when completing. |
| 5.5 | Estimates use story points or hours, chosen per project. |
| 5.6 | Kanban projects have an optional backlog column, off by default. |

## Area 6: Hierarchy and timeline

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 6.1 | Three levels: Epic, then Story, Task or Bug, then Subtask. |
| 6.2 | Epics show progress by count of items and by estimate, done against total. |
| 6.3 | A timeline shows epics as bars with start and due dates, and their child items when expanded. Dates can be dragged. |
| 6.4 | "Blocks" links show as dependency lines on the timeline. |
| 6.5 | Levels above epic come later. |

## Area 7: Custom fields

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 7.1 | Field types: short text, long text (rich), number, date, date and time, single choice, multiple choice, person, people, checkbox and address (URL). |
| 7.2 | Organization admins create fields; project admins choose which fields their project uses, per item type, and their order. |
| 7.3 | Project admins can make a field required, per item type. |
| 7.4 | Custom fields work in filters, list columns, board cards and CSV. |
| 7.5 | Removing a field from a project hides its values; they come back if it is added again. |

## Area 8: Search and filters

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 8.1 | A filter builder with field, operator and value pickers, and a text filter language for the same conditions, such as `project = WEB AND status category != Done AND assignee = me ORDER BY priority`. Both edit the same filter. The language is our own design. |
| 8.2 | Full-text search over summaries, descriptions and comments, joined with field conditions. |
| 8.3 | Every result, count and chart is limited to items the person can view. |
| 8.4 | Filters can be saved, kept private or shared with groups, SBUs or projects. A shared filter still shows each person only what they can view. |
| 8.5 | The list view shows chosen columns, sorts by any column and opens items in a side panel. |
| 8.6 | Bulk edit of up to 1,000 items: change fields, transition, move or delete. It runs as a background job, skips items the person can't change and reports which. |
| 8.7 | Ctrl+K quick find for items by key or summary, projects, boards and filters. |

## Area 9: Comments, history and time

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 9.1 | Comments with the rich editor, replies, mentions and emoji reactions. |
| 9.2 | Authors edit or delete their own comments, marked edited. Project admins can delete any, audited. |
| 9.3 | Every field change is kept in an append-only history with who, when, from and to. |
| 9.4 | The item's activity shows comments, history and work logs, together or separately. |
| 9.5 | Time tracking: original estimate, time spent and time remaining. Anyone with the Log work permission logs time with a date and note. |
| 9.6 | Comment visibility limited to a role comes later. |

## Area 10: Files

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 10.1 | Attachments on items. Anyone who can view the item can open them; every download checks permission and S3 files are never public. |
| 10.2 | 100 MB per file by default, set by organization admins. Risky types (HTML, scripts, SVG) only download. |
| 10.3 | Previews for images, PDF, video, audio and text. |
| 10.4 | Images can be pasted or dragged into descriptions and comments. |
| 10.5 | Optional ClamAV scanning, off by default, as in the Knowledge Hub. |

## Area 11: Notifications and watching

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 11.1 | The reporter, assignee and anyone who comments watch an item automatically, which can be turned off per person. Anyone who can view an item can watch it. |
| 11.2 | Notices for: assigned to me, mentioned, comments, status changes and field changes on watched items, due date tomorrow, sprint started or completed in my projects, access requests. |
| 11.3 | In-app always; email through SMTP if set up, with per-person choices by event. Access is rechecked before sending. |
| 11.4 | Several changes by one person to one item within 2 minutes become one notice. |

## Area 12: Permissions

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 12.1 | Organization groups are managed by organization admins, and SBU groups by SBU admins. |
| 12.2 | Project permissions: browse, create, edit, transition, assign, be assigned, comment, attach, log work, delete, manage sprints, manage releases, administer. |
| 12.3 | Three project roles: Viewer, Member and Administrator, each with a default set of permissions that project admins can adjust per project. Roles are granted to SBUs, groups or people. |
| 12.4 | In a new project, its SBU's members are Members and the SBU admins are Administrators. |
| 12.5 | Restricted items: anyone who can edit an item can limit who views it to chosen groups or people, never beyond the project. Subtasks follow their parent's restriction. They can't lock themselves out. |
| 12.6 | Project admins can't open restricted items automatically, but can remove a restriction, which is audited and notifies the reporter. |
| 12.7 | A missing item and a hidden item give the same "Not found or no access" response, with a request button. Requests go to project admins only if the item exists. |
| 12.8 | Removing a person from an SBU ends their access through it at once, including live board updates. |
| 12.9 | Shared permission schemes across projects come later. |

## Area 13: Releases and components

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 13.1 | Projects have versions with a name, description, start and release date. |
| 13.2 | Items have fix versions and affects versions. |
| 13.3 | Releasing a version asks what to do with unfinished items: move them to another version or leave them. |
| 13.4 | Each version shows progress and generates release notes grouped by item type, from items the reader can view. |
| 13.5 | Released versions can be archived. |

## Area 14: Reports and dashboards

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 14.1 | Reports: sprint burndown, velocity, sprint report, cumulative flow, created vs resolved, and control chart (cycle time). |
| 14.2 | Dashboards are private or shared with groups, SBUs or projects, like filters. |
| 14.3 | Gadgets: filter results, count by field (pie or bar), assigned to me, activity, sprint burndown, created vs resolved, and a text note. |
| 14.4 | Every report and gadget counts only items the viewer can view, so two people can see different numbers on one dashboard. |
| 14.5 | Charts use the shared chart style with light and dark modes. |

## Area 15: Home and profiles

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 15.1 | Home ("Your work") shows items assigned to me, reported by me, watched, recently viewed, and my boards and projects. |
| 15.2 | Profiles show name, initials, photo, title, SBUs and recent work the viewer can see. |
| 15.3 | Personal analytics come later. |

## Area 16: Administration

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 16.1 | Accounts work as in the Knowledge Hub (its 13.1 to 13.6): first admin by command, invitations by email or one-time link, 12-character passwords, lockout, optional or required two-step sign-in, deactivate but never delete. |
| 16.2 | Organization admins manage the global lists: item types, priorities, resolutions, link types and custom fields. |
| 16.3 | The audit log is append-only. Organization admins see all events, SBU admins their own SBU's. It never holds descriptions or comments; titles of restricted items are hidden. |
| 16.4 | Automation rules come later. |

## Area 17: Import and export

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 17.1 | Export the current filter or list to CSV, only items the person can view, with the columns shown. |
| 17.2 | Import CSV into one project, with a preview, field mapping and a dry run. It runs as a background job. |
| 17.3 | Documented, tested backup scripts cover the database and files together. |

## Area 18: Other

Approved by the owner as recommended, 2026-12-02:

| ID | Decision |
|---|---|
| 18.1 | A Knowledge Hub page address pasted into a work item shows as a plain link. Deeper integration (shared sign-in, previews, creating a page from an item) comes later. |
| 18.2 | Links to commits and pull requests in GitHub: see area 19 (Phase 23). Other code hosts come later. |
| 18.3 | A public API and webhooks come later, after SSO. |
| 18.4 | AI features come later, optional and off by default. |
| 18.5 | A service desk, forms and goals are not planned. |

## Area 19: Code host integration

Approved by the owner on 2026-12-11, from the Phase 23 plan (its D numbers are in brackets):

| ID | Decision |
|---|---|
| 19.1 | GitHub.com and GitHub Enterprise Server, through a read-only GitHub App that each installation creates. Its settings live in the environment, and the integration is off when they are empty. (D1 to D3) |
| 19.2 | Updates arrive by signed webhooks. Connecting a repository, or "Sync again", catches up on the last 90 days. (D4, D5) |
| 19.3 | Organization admins (`code-hosts.manage`) connect repositories to one or more projects. Project admins see them read-only. (D6, D7, D25) |
| 19.4 | Branch names, commit messages and pull request titles that name an item key link to that item, if its project is connected to the repository. Old keys resolve. (D8 to D10) |
| 19.5 | No email addresses, code or diffs are stored. GitHub text shows as plain text. (D11, D12) |
| 19.6 | An item's Development panel shows its pull requests, branches and commits to anyone who can view the item, live. (D14, D15, D20) |
| 19.7 | No status changes from commits or merges, no account matching, no notifications, no history rows. Board, list, filter and report use comes later. (D17 to D21) |
