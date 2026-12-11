import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  DELIVERY_STATUSES,
  MAX_BRANCH,
  MAX_COMMIT_MESSAGE,
  MAX_LOGIN,
  MAX_PERSON_NAME,
  MAX_REPOSITORY_NAME,
  MAX_TITLE,
  MAX_URL,
  PULL_REQUEST_STATES,
  type DeliveryStatus,
  type PullRequestState,
} from "../../modules/code-hosts/code-host-rules";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { users } from "./users";
import { workItems } from "./work-items";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));
const atMost = (column: unknown, max: number) => sql`length(${column}) <= ${sql.raw(String(max))}`;

/**
 * GitHub App installations this site has heard of (Phase 23 D2): one per GitHub organization or
 * account the App is installed on. Kept current by `installation` webhooks and "Refresh from GitHub".
 */
export const codeHostInstallations = pgTable(
  "code_host_installations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    githubInstallationId: bigint("github_installation_id", { mode: "number" }).notNull(),
    accountLogin: text("account_login").notNull(),
    accountType: text("account_type").notNull(),
    suspended: boolean("suspended").notNull().default(false),
    /** Set when the App is uninstalled; its repositories are then unavailable. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("code_host_installations_github_unique").on(table.organizationId, table.githubInstallationId),
    check("code_host_installations_login_check", atMost(table.accountLogin, MAX_LOGIN)),
    check("code_host_installations_type_check", atMost(table.accountType, 40)),
  ],
);

/**
 * Repositories the App can read (D6, D7). `available` is false once the App loses access; its
 * connections then stay until an admin removes them, and nothing new arrives.
 */
export const codeHostRepositories = pgTable(
  "code_host_repositories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    installationId: uuid("installation_id")
      .notNull()
      .references(() => codeHostInstallations.id),
    githubRepositoryId: bigint("github_repository_id", { mode: "number" }).notNull(),
    fullName: text("full_name").notNull(),
    defaultBranch: text("default_branch"),
    htmlUrl: text("html_url"),
    private: boolean("private").notNull().default(true),
    available: boolean("available").notNull().default(true),
    /** When a catch-up last finished, and when one was last asked for (D5). */
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    syncRequestedAt: timestamp("sync_requested_at", { withTimezone: true }),
    lastDeliveryAt: timestamp("last_delivery_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("code_host_repositories_github_unique").on(table.organizationId, table.githubRepositoryId),
    index("code_host_repositories_installation_index").on(table.installationId),
    check("code_host_repositories_name_check", sql`length(${table.fullName}) between 1 and ${sql.raw(String(MAX_REPOSITORY_NAME))}`),
    check("code_host_repositories_branch_check", atMost(table.defaultBranch, MAX_BRANCH)),
    check("code_host_repositories_url_check", atMost(table.htmlUrl, MAX_URL)),
  ],
);

/** Which projects a repository is connected to (D6, D7). Keys link only to items in these. */
export const codeHostRepositoryProjects = pgTable(
  "code_host_repository_projects",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => codeHostRepositories.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    connectedByUserId: uuid("connected_by_user_id")
      .notNull()
      .references(() => users.id),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.repositoryId, table.projectId] }),
    index("code_host_repository_projects_project_index").on(table.projectId),
  ],
);

/** Branches whose name names an item (D8). Removed when GitHub deletes the branch (D13, D28). */
export const codeHostBranches = pgTable(
  "code_host_branches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => codeHostRepositories.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    headSha: text("head_sha"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("code_host_branches_name_unique").on(table.repositoryId, table.name),
    check("code_host_branches_name_check", sql`length(${table.name}) between 1 and ${sql.raw(String(MAX_BRANCH))}`),
    check("code_host_branches_sha_check", sql`${table.headSha} ~ '^[0-9a-f]{40}$'`),
  ],
);

/** Commits whose message names an item (D8, D11). Kept after a force push (D28). */
export const codeHostCommits = pgTable(
  "code_host_commits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => codeHostRepositories.id, { onDelete: "cascade" }),
    sha: text("sha").notNull(),
    message: text("message").notNull(),
    authorName: text("author_name").notNull(),
    authorLogin: text("author_login"),
    committedAt: timestamp("committed_at", { withTimezone: true }).notNull(),
    htmlUrl: text("html_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("code_host_commits_sha_unique").on(table.repositoryId, table.sha),
    check("code_host_commits_sha_check", sql`${table.sha} ~ '^[0-9a-f]{40}$'`),
    check("code_host_commits_message_check", atMost(table.message, MAX_COMMIT_MESSAGE)),
    check("code_host_commits_author_check", atMost(table.authorName, MAX_PERSON_NAME)),
    check("code_host_commits_login_check", atMost(table.authorLogin, MAX_LOGIN)),
    check("code_host_commits_url_check", atMost(table.htmlUrl, MAX_URL)),
  ],
);

/** Pull requests whose title or head branch names an item (D8, D11). */
export const codeHostPullRequests = pgTable(
  "code_host_pull_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => codeHostRepositories.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    state: text("state").$type<PullRequestState>().notNull(),
    headBranch: text("head_branch").notNull(),
    baseBranch: text("base_branch").notNull(),
    authorLogin: text("author_login"),
    htmlUrl: text("html_url"),
    githubUpdatedAt: timestamp("github_updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("code_host_pull_requests_number_unique").on(table.repositoryId, table.number),
    check("code_host_pull_requests_state_check", sql`${table.state} in (${list(PULL_REQUEST_STATES)})`),
    check("code_host_pull_requests_title_check", atMost(table.title, MAX_TITLE)),
    check("code_host_pull_requests_branches_check", sql`${atMost(table.headBranch, MAX_BRANCH)} and ${atMost(table.baseBranch, MAX_BRANCH)}`),
    check("code_host_pull_requests_login_check", atMost(table.authorLogin, MAX_LOGIN)),
    check("code_host_pull_requests_url_check", atMost(table.htmlUrl, MAX_URL)),
  ],
);

/** Links from GitHub to items, by item ID, so they follow a moved item (D9). */
export const codeHostBranchItems = pgTable(
  "code_host_branch_items",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => codeHostBranches.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
  },
  (table) => [
    primaryKey({ columns: [table.branchId, table.itemId] }),
    index("code_host_branch_items_item_index").on(table.itemId),
  ],
);

export const codeHostCommitItems = pgTable(
  "code_host_commit_items",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    commitId: uuid("commit_id")
      .notNull()
      .references(() => codeHostCommits.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
  },
  (table) => [
    primaryKey({ columns: [table.commitId, table.itemId] }),
    index("code_host_commit_items_item_index").on(table.itemId),
  ],
);

export const codeHostPullRequestItems = pgTable(
  "code_host_pull_request_items",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    pullRequestId: uuid("pull_request_id")
      .notNull()
      .references(() => codeHostPullRequests.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
  },
  (table) => [
    primaryKey({ columns: [table.pullRequestId, table.itemId] }),
    index("code_host_pull_request_items_item_index").on(table.itemId),
  ],
);

/**
 * Webhook deliveries (D4): what was kept of each body, until it is processed, and its outcome for
 * 30 days, to recognize GitHub's repeats and count recent failures (D13, D25). Never the raw body.
 */
export const codeHostDeliveries = pgTable(
  "code_host_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    /** GitHub's `X-GitHub-Delivery`, the same on a redelivery. */
    deliveryId: text("delivery_id").notNull(),
    event: text("event").notNull(),
    githubRepositoryId: bigint("github_repository_id", { mode: "number" }),
    /** Cleared once processed. */
    data: jsonb("data").$type<Record<string, unknown>>(),
    status: text("status").$type<DeliveryStatus>().notNull().default("pending"),
    errorCode: text("error_code"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("code_host_deliveries_delivery_unique").on(table.organizationId, table.deliveryId),
    index("code_host_deliveries_received_index").on(table.receivedAt),
    index("code_host_deliveries_status_index").on(table.status, table.receivedAt),
    check("code_host_deliveries_status_check", sql`${table.status} in (${list(DELIVERY_STATUSES)})`),
    check("code_host_deliveries_delivery_check", sql`length(${table.deliveryId}) between 1 and 100`),
    check("code_host_deliveries_event_check", sql`length(${table.event}) between 1 and 60`),
    check("code_host_deliveries_error_check", atMost(table.errorCode, 60)),
  ],
);
