import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import {
  customFieldOptions,
  customFields,
  itemTypes,
  priorities,
  projectComponents,
  projects,
  projectVersions,
  resolutions,
  sprints,
  users,
  workflows,
  workflowStatuses,
  workItems,
} from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { holdsOnItem, itemFilter } from "@/modules/permissions/item-access";
import { projectFilter } from "@/modules/permissions/project-access";
import type { SearchLanguage } from "@/modules/search/search-rules";

import {
  checkFilter,
  type CheckedCondition,
  type CheckedFilter,
  type CheckedNode,
  type CheckedSort,
  type CheckedValue,
  type CustomFieldInfo,
  type ResolvedField,
} from "./filter-fields";
import { FilterError, parseFilter, type Operator, type ParsedFilter } from "./filter-language";

/**
 * Compiles a checked filter to SQL over `work_items` (8.1, Phase 14 D6): every value is a parameter,
 * and names become IDs looked up only among what the reader may see. The caller always adds the
 * access filter outside what this returns, so no condition can widen it (`README.md` 6, 7.11).
 */

export type FilterContext = {
  tx: Transaction;
  userId: string;
  organizationId: string;
  /** The organization's time zone, for `created`, `updated` and date-and-time fields (D4). */
  timeZone: string;
  today: string;
  language: SearchLanguage;
  /**
   * For a filter someone else wrote (C4): projects and items the reader can't view match nothing
   * instead of failing, and are reported as hidden references.
   */
  lenient: boolean;
};

export type CompiledFilter = {
  checked: CheckedFilter;
  where: SQL;
  orderBy: SQL[];
  /** True when the filter names a project or item the reader can't view (C4). */
  hiddenReferences: boolean;
};

const TRUE = sql`true`;
const FALSE = sql`false`;

const id = sql`${workItems.id}`;
const level = sql`(select t.level from item_types t where t.id = ${workItems.itemTypeId})`;
/** A subtask is in its parent's sprint (5.1); epics are in none. */
const effectiveSprint = sql`coalesce(${workItems.sprintId}, (select p.sprint_id from work_items p where p.id = ${workItems.parentId}))`;
/** A standard item's epic is its parent; a subtask's is its parent's (6.1, Phase 9 D1). */
const epicOf = sql`(case ${level} when 'standard' then ${workItems.parentId} when 'subtask' then (select pp.parent_id from work_items pp where pp.id = ${workItems.parentId}) end)`;
const restrictedItem = sql`(case ${level} when 'subtask' then ${workItems.parentId} else ${workItems.id} end)`;
/** The item whose versions an item has: a subtask's parent (Phase 15 D11), otherwise itself. */
const versionOwner = restrictedItem;

const fail = (message: string, value: { start: number; end: number }): never => {
  throw new FilterError(message, value.start, Math.max(value.end, value.start + 1));
};

const unique = <T>(values: T[]) => [...new Set(values)];

class Compiler {
  hiddenReferences = false;

  constructor(private readonly ctx: FilterContext) {}

  private get user(): SQL {
    return sql`${this.ctx.userId}::uuid`;
  }

  private viewable(item: SQL): SQL {
    return holdsOnItem(this.user, item, "project.browse");
  }

  /** A name nobody can be shown: refused, or for someone else's filter, matching nothing (C4). */
  private hidden(message: string, value: CheckedValue): void {
    if (!this.ctx.lenient) fail(message, value);
    this.hiddenReferences = true;
  }

  private names(values: readonly CheckedValue[]): CheckedValue[] {
    return values.filter((value) => value.kind === "name");
  }

  private async projectIds(values: readonly CheckedValue[]): Promise<string[]> {
    const ids: string[] = [];
    for (const value of values) {
      const text = value.kind === "name" ? value.text : "";
      const rows = await this.ctx.tx
        .select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.organizationId, this.ctx.organizationId),
            or(sql`${projects.key} = ${text.toUpperCase()}`, sql`lower(${projects.name}) = ${text.toLowerCase()}`),
            projectFilter(this.ctx.userId, "project.browse"),
          ),
        );
      // A missing project and one the reader can't browse read the same (C3).
      if (rows.length === 0) this.hidden(`Project "${text}" not found or no access.`, value);
      ids.push(...rows.map((row) => row.id));
    }
    return unique(ids);
  }

  private async itemIds(values: readonly CheckedValue[]): Promise<string[]> {
    const ids: string[] = [];
    for (const value of values) {
      if (value.kind !== "key") continue;
      const [row] = await this.ctx.tx
        .select({ id: workItems.id })
        .from(workItems)
        .innerJoin(projects, eq(projects.id, workItems.projectId))
        .where(
          and(
            eq(projects.organizationId, this.ctx.organizationId),
            eq(projects.key, value.key.projectKey),
            eq(workItems.number, value.key.number),
            itemFilter(this.ctx.userId, "project.browse"),
          ),
        );
      // Hidden and missing items give the same message (C3, ITEMS-001).
      if (!row) this.hidden(`${value.text} not found or no access.`, value);
      else ids.push(row.id);
    }
    return unique(ids);
  }

  private async byName(
    values: readonly CheckedValue[],
    what: string,
    lookup: (lower: string) => Promise<string[]>,
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const value of this.names(values)) {
      const found = await lookup((value as { text: string }).text.toLowerCase());
      if (found.length === 0) fail(`No ${what} called "${(value as { text: string }).text}".`, value);
      ids.push(...found);
    }
    return unique(ids);
  }

  private async personIds(values: readonly CheckedValue[]): Promise<string[]> {
    const ids: string[] = [];
    for (const value of values) {
      if (value.kind === "me") {
        ids.push(this.ctx.userId);
        continue;
      }
      if (value.kind !== "name") continue;
      const lower = value.text.toLowerCase();
      const rows = await this.ctx.tx
        .select({ id: users.id, email: users.email, name: users.name })
        .from(users)
        .where(
          and(
            eq(users.organizationId, this.ctx.organizationId),
            or(sql`lower(${users.email}) = ${lower}`, sql`lower(${users.name}) = ${lower}`),
          ),
        )
        .limit(6);
      const byEmail = rows.filter((row) => row.email?.toLowerCase() === lower);
      const found = byEmail.length > 0 ? byEmail : rows;
      if (found.length === 0) fail(`No one called "${value.text}".`, value);
      if (found.length > 1) {
        const emails = found
          .slice(0, 5)
          .map((row) => row.email)
          .filter(Boolean)
          .join(", ");
        fail(`More than one person is called "${value.text}". Use an email instead: ${emails}.`, value);
      }
      ids.push(found[0].id);
    }
    return unique(ids);
  }

  /** "is" for `=` and `in`, "is not" for `!=` and `not in`, empty for the empty operators. */
  private apply(operator: Operator, matches: SQL, empty: SQL | null): SQL {
    switch (operator) {
      case "=":
      case "in":
        return sql`coalesce(${matches}, false)`;
      case "!=":
      case "not in":
        return sql`not coalesce(${matches}, false)`;
      case "is empty":
        return empty ?? FALSE;
      case "is not empty":
        return empty ? sql`not (${empty})` : TRUE;
      default:
        return FALSE;
    }
  }

  private among(column: SQL, ids: string[]): SQL {
    return ids.length === 0 ? FALSE : inArray(column, ids);
  }

  private comparison(operator: Operator, column: SQL, value: SQL): SQL {
    switch (operator) {
      case "=":
        return sql`coalesce(${column} = ${value}, false)`;
      case "!=":
        return sql`not coalesce(${column} = ${value}, false)`;
      case "<":
        return sql`coalesce(${column} < ${value}, false)`;
      case "<=":
        return sql`coalesce(${column} <= ${value}, false)`;
      case ">":
        return sql`coalesce(${column} > ${value}, false)`;
      case ">=":
        return sql`coalesce(${column} >= ${value}, false)`;
      case "is empty":
        return sql`${column} is null`;
      case "is not empty":
        return sql`${column} is not null`;
      default:
        return FALSE;
    }
  }

  private localDay(instant: SQL): SQL {
    return sql`(timezone(${this.ctx.timeZone}, ${instant}))::date`;
  }

  private query(words: string): SQL {
    return sql`websearch_to_tsquery(${this.ctx.language}::regconfig, ${words})`;
  }

  /** Items with an entry matching the words: all text, the summary, the description or comments. */
  private textMatch(scope: "text" | "summary" | "description" | "comment", words: string): SQL {
    const query = this.query(words);
    const entry =
      scope === "summary"
        ? sql`e.comment_id is null and ts_filter(e.vector, '{a}') @@ ${query}`
        : scope === "description"
          ? sql`e.comment_id is null and ts_filter(e.vector, '{c}') @@ ${query}`
          : scope === "comment"
            ? sql`e.comment_id is not null and e.vector @@ ${query}`
            : sql`e.vector @@ ${query}`;
    return sql`${id} in (select e.item_id from item_search_entries e where e.organization_id = ${this.ctx.organizationId} and ${entry})`;
  }

  private words(condition: CheckedCondition): SQL {
    const value = condition.values[0];
    const words = value?.kind === "words" ? value.text : "";
    const field = condition.field.kind === "standard" ? condition.field.id : "text";
    const scope = (["summary", "description", "comment"] as string[]).includes(field)
      ? (field as "summary" | "description" | "comment")
      : "text";
    const match = this.textMatch(scope, words);
    return condition.operator === "!~" ? sql`not (${match})` : match;
  }

  private async standard(condition: CheckedCondition, field: Extract<ResolvedField, { kind: "standard" }>): Promise<SQL> {
    const { operator, values } = condition;
    const { tx, organizationId } = this.ctx;
    switch (field.id) {
      case "project":
        return this.apply(operator, this.among(sql`${workItems.projectId}`, await this.projectIds(values)), null);
      case "key":
        return this.apply(operator, this.among(id, await this.itemIds(values)), null);
      case "type": {
        const ids = await this.byName(values, "type", async (lower) =>
          (
            await tx
              .select({ id: itemTypes.id })
              .from(itemTypes)
              .where(and(eq(itemTypes.organizationId, organizationId), sql`lower(${itemTypes.name}) = ${lower}`))
          ).map((row) => row.id),
        );
        return this.apply(operator, this.among(sql`${workItems.itemTypeId}`, ids), null);
      }
      case "status": {
        // Only statuses of projects the reader can browse, so names elsewhere stay unknown (D5).
        const ids = await this.byName(values, "status", async (lower) =>
          (
            await tx
              .select({ id: workflowStatuses.id })
              .from(workflowStatuses)
              .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
              .innerJoin(projects, eq(projects.id, workflows.projectId))
              .where(
                and(
                  eq(workflowStatuses.organizationId, organizationId),
                  sql`lower(${workflowStatuses.name}) = ${lower}`,
                  projectFilter(this.ctx.userId, "project.browse"),
                ),
              )
          ).map((row) => row.id),
        );
        return this.apply(operator, this.among(sql`${workItems.statusId}`, ids), null);
      }
      case "status category": {
        const categories = unique(values.flatMap((value) => (value.kind === "category" ? [value.value] : [])));
        // Not correlated, so it runs once rather than for each item (D34).
        const statusIds = sql`select s.id from workflow_statuses s where ${inArray(sql`s.category`, categories)}`;
        return this.apply(operator, sql`${workItems.statusId} in (${statusIds})`, null);
      }
      case "resolution": {
        const ids = await this.byName(values, "resolution", async (lower) =>
          (
            await tx
              .select({ id: resolutions.id })
              .from(resolutions)
              .where(and(eq(resolutions.organizationId, organizationId), sql`lower(${resolutions.name}) = ${lower}`))
          ).map((row) => row.id),
        );
        return this.apply(operator, this.among(sql`${workItems.resolutionId}`, ids), sql`${workItems.resolutionId} is null`);
      }
      case "priority": {
        const ids = await this.byName(values, "priority", async (lower) =>
          (
            await tx
              .select({ id: priorities.id })
              .from(priorities)
              .where(and(eq(priorities.organizationId, organizationId), sql`lower(${priorities.name}) = ${lower}`))
          ).map((row) => row.id),
        );
        return this.apply(operator, this.among(sql`${workItems.priorityId}`, ids), null);
      }
      case "assignee":
        return this.apply(
          operator,
          this.among(sql`${workItems.assigneeUserId}`, await this.personIds(values)),
          sql`${workItems.assigneeUserId} is null`,
        );
      case "reporter":
        return this.apply(operator, this.among(sql`${workItems.reporterUserId}`, await this.personIds(values)), null);
      case "watcher": {
        const ids = await this.personIds(values);
        const watched =
          ids.length === 0
            ? FALSE
            : sql`exists (select 1 from item_watches w where w.item_id = ${id} and w.state = 'watching' and ${inArray(sql`w.user_id`, ids)})`;
        return this.apply(operator, watched, null);
      }
      case "label": {
        const labels = unique(values.flatMap((value) => (value.kind === "name" ? [value.text.toLowerCase()] : [])));
        const labelled =
          labels.length === 0
            ? FALSE
            : sql`exists (select 1 from work_item_labels l where l.item_id = ${id} and ${inArray(sql`lower(l.label)`, labels)})`;
        return this.apply(operator, labelled, sql`not exists (select 1 from work_item_labels l where l.item_id = ${id})`);
      }
      case "sprint": {
        const states = unique(values.flatMap((value) => (value.kind === "sprint-state" ? [value.value] : [])));
        const ids = await this.byName(values, "sprint", async (lower) =>
          (
            await tx
              .select({ id: sprints.id })
              .from(sprints)
              .innerJoin(projects, eq(projects.id, sprints.projectId))
              .where(
                and(
                  eq(sprints.organizationId, organizationId),
                  isNull(sprints.deletedAt),
                  sql`lower(${sprints.name}) = ${lower}`,
                  projectFilter(this.ctx.userId, "project.browse"),
                ),
              )
          ).map((row) => row.id),
        );
        const inSprint = or(
          ids.length > 0 ? inArray(effectiveSprint, ids) : undefined,
          states.length > 0
            ? sql`exists (select 1 from sprints s where s.id = ${effectiveSprint} and s.deleted_at is null and ${inArray(sql`s.state`, states)})`
            : undefined,
        ) ?? FALSE;
        return this.apply(operator, inSprint, sql`${effectiveSprint} is null`);
      }
      case "component": {
        // Names among projects the reader can browse; a name used in several matches each (Phase 15 D21).
        const ids = await this.byName(values, "component", async (lower) =>
          (
            await tx
              .select({ id: projectComponents.id })
              .from(projectComponents)
              .innerJoin(projects, eq(projects.id, projectComponents.projectId))
              .where(
                and(
                  eq(projectComponents.organizationId, organizationId),
                  isNull(projectComponents.deletedAt),
                  sql`lower(${projectComponents.name}) = ${lower}`,
                  projectFilter(this.ctx.userId, "project.browse"),
                ),
              )
          ).map((row) => row.id),
        );
        const has = (test: SQL) => sql`exists (select 1 from work_item_components c where c.item_id = ${id} and ${test})`;
        return this.apply(operator, ids.length === 0 ? FALSE : has(inArray(sql`c.component_id`, ids)), sql`not ${has(TRUE)}`);
      }
      case "fix version":
      case "affects version": {
        const kind = field.id === "fix version" ? "fix" : "affects";
        const states = unique(values.flatMap((value) => (value.kind === "version-state" ? [value.value] : [])));
        const ids = await this.byName(values, "version", async (lower) =>
          (
            await tx
              .select({ id: projectVersions.id })
              .from(projectVersions)
              .innerJoin(projects, eq(projects.id, projectVersions.projectId))
              .where(
                and(
                  eq(projectVersions.organizationId, organizationId),
                  isNull(projectVersions.deletedAt),
                  sql`lower(${projectVersions.name}) = ${lower}`,
                  projectFilter(this.ctx.userId, "project.browse"),
                ),
              )
          ).map((row) => row.id),
        );
        // A subtask's versions are its parent's (Phase 15 D11). The owner is worked out per row, so
        // the version's items are gathered once and looked up, not searched for each row.
        const has = (test: SQL) =>
          sql`${versionOwner} in (select v.item_id from work_item_versions v where v.kind = ${kind} and ${test})`;
        // Released includes archived (D21).
        const stateTest = states.flatMap((state) =>
          state === "released" ? [sql`'released'`, sql`'archived'`] : [sql`'unreleased'`],
        );
        const inVersion =
          or(
            ids.length > 0 ? has(inArray(sql`v.version_id`, ids)) : undefined,
            stateTest.length > 0
              ? has(sql`exists (select 1 from project_versions pv where pv.id = v.version_id and pv.state in (${sql.join(stateTest, sql`, `)}))`)
              : undefined,
          ) ?? FALSE;
        return this.apply(operator, inVersion, sql`not ${has(TRUE)}`);
      }
      case "parent": {
        const ids = operator.includes("empty") ? [] : await this.itemIds(values);
        // A parent the reader can't view reads as none.
        const none = sql`(${workItems.parentId} is null or not ${this.viewable(sql`${workItems.parentId}`)})`;
        return this.apply(operator, this.among(sql`${workItems.parentId}`, ids), none);
      }
      case "epic": {
        const ids = operator.includes("empty") ? [] : await this.itemIds(values);
        const none = sql`(${epicOf} is null or not ${this.viewable(epicOf)})`;
        return this.apply(operator, this.among(epicOf, ids), none);
      }
      case "linked": {
        const ids = operator.includes("empty") ? [] : await this.itemIds(values);
        const linked =
          ids.length === 0
            ? FALSE
            : sql`exists (select 1 from work_item_links l where (l.source_item_id = ${id} and ${inArray(sql`l.target_item_id`, ids)}) or (l.target_item_id = ${id} and ${inArray(sql`l.source_item_id`, ids)}))`;
        // Links to items the reader can't view are hidden (2.6), so they don't count.
        const none = sql`not exists (select 1 from work_item_links l where (l.source_item_id = ${id} and ${this.viewable(sql`l.target_item_id`)}) or (l.target_item_id = ${id} and ${this.viewable(sql`l.source_item_id`)}))`;
        return this.apply(operator, linked, none);
      }
      case "restricted": {
        const value = values[0];
        const restricted = sql`exists (select 1 from work_item_restrictions r where r.item_id = ${restrictedItem})`;
        return value?.kind === "boolean" && !value.value ? sql`not ${restricted}` : restricted;
      }
      case "estimate": {
        const value = values[0];
        return this.comparison(operator, sql`${workItems.estimate}`, value?.kind === "number" ? sql`${value.value}::numeric` : sql`null`);
      }
      case "due":
      case "start": {
        const value = values[0];
        const column = field.id === "due" ? sql`${workItems.dueDate}` : sql`${workItems.startDate}`;
        return this.comparison(operator, column, value?.kind === "day" ? sql`${value.day}::date` : sql`null`);
      }
      case "created":
      case "updated": {
        const value = values[0];
        const column = this.localDay(field.id === "created" ? sql`${workItems.createdAt}` : sql`${workItems.updatedAt}`);
        return this.comparison(operator, column, value?.kind === "day" ? sql`${value.day}::date` : sql`null`);
      }
      case "description":
        if (operator === "is empty") return sql`${workItems.description} is null`;
        if (operator === "is not empty") return sql`${workItems.description} is not null`;
        return this.words(condition);
      case "summary":
      case "comment":
      case "text":
        return this.words(condition);
    }
  }

  private async custom(condition: CheckedCondition, field: Extract<ResolvedField, { kind: "custom" }>): Promise<SQL> {
    const { operator, values } = condition;
    // Values of a field the item's type doesn't use in its project are hidden (7.5).
    const active = sql`exists (select 1 from project_item_type_fields f where f.project_id = ${workItems.projectId} and f.item_type_id = ${workItems.itemTypeId} and f.field_id = ${field.id})`;
    const has = (test: SQL) =>
      sql`(${active} and exists (select 1 from work_item_field_values v where v.item_id = ${id} and v.field_id = ${field.id} and ${test}))`;
    const empty = sql`not ${has(TRUE)}`;
    const first = values[0];
    switch (field.type) {
      case "short-text":
      case "url": {
        if (operator === "~" || operator === "!~") {
          const text = first?.kind === "words" ? first.text : "";
          const pattern = `%${text.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
          const match = has(sql`lower(v.text_value) like ${pattern}`);
          return operator === "!~" ? sql`not ${match}` : match;
        }
        const texts = unique(values.flatMap((value) => ("text" in value ? [value.text.toLowerCase()] : [])));
        return this.apply(operator, texts.length === 0 ? FALSE : has(inArray(sql`lower(v.text_value)`, texts)), empty);
      }
      case "long-text":
        return this.apply(operator, FALSE, empty);
      case "number": {
        if (operator === "is empty" || operator === "is not empty") return this.apply(operator, FALSE, empty);
        const value = first?.kind === "number" ? sql`${first.value}::numeric` : sql`null`;
        if (operator === "!=") return sql`not ${has(sql`v.number_value = ${value}`)}`;
        return has(this.comparison(operator, sql`v.number_value`, value));
      }
      case "date":
      case "date-time": {
        if (operator === "is empty" || operator === "is not empty") return this.apply(operator, FALSE, empty);
        const value = first?.kind === "day" ? sql`${first.day}::date` : sql`null`;
        const column = field.type === "date" ? sql`v.date_value` : this.localDay(sql`v.instant_value`);
        if (operator === "!=") return sql`not ${has(sql`${column} = ${value}`)}`;
        return has(this.comparison(operator, column, value));
      }
      case "single-choice":
      case "multiple-choice": {
        const ids = operator.includes("empty")
          ? []
          : await this.byName(values, `option of ${field.name}`, async (lower) =>
              (
                await this.ctx.tx
                  .select({ id: customFieldOptions.id })
                  .from(customFieldOptions)
                  .where(and(eq(customFieldOptions.fieldId, field.id), sql`lower(${customFieldOptions.name}) = ${lower}`))
              ).map((row) => row.id),
            );
        return this.apply(operator, ids.length === 0 ? FALSE : has(inArray(sql`v.option_id`, ids)), empty);
      }
      case "person":
      case "people": {
        const ids = operator.includes("empty") ? [] : await this.personIds(values);
        return this.apply(operator, ids.length === 0 ? FALSE : has(inArray(sql`v.user_id`, ids)), empty);
      }
      case "checkbox":
        return first?.kind === "boolean" && !first.value ? empty : has(TRUE);
    }
  }

  async node(node: CheckedNode): Promise<SQL> {
    switch (node.kind) {
      case "condition":
        return node.field.kind === "standard" ? this.standard(node, node.field) : this.custom(node, node.field);
      case "not":
        return sql`not (${await this.node(node.item)})`;
      case "and":
      case "or": {
        const parts: SQL[] = [];
        for (const item of node.items) parts.push(sql`(${await this.node(item)})`);
        return sql.join(parts, node.kind === "and" ? sql` and ` : sql` or `);
      }
    }
  }

  /** A column's sort value (D8), for standard and custom fields. */
  sortValue(field: ResolvedField): SQL[] {
    if (field.kind === "custom") {
      const value = (column: string) =>
        sql`(select ${sql.raw(column)} from work_item_field_values v where v.item_id = ${id} and v.field_id = ${field.id} and exists (select 1 from project_item_type_fields f where f.project_id = ${workItems.projectId} and f.item_type_id = ${workItems.itemTypeId} and f.field_id = ${field.id}) limit 1)`;
      switch (field.type) {
        case "short-text":
        case "url":
          return [value("lower(v.text_value)")];
        case "number":
          return [value("v.number_value")];
        case "date":
          return [value("v.date_value")];
        case "date-time":
          return [value("v.instant_value")];
        case "single-choice":
          return [value("(select o.position from custom_field_options o where o.id = v.option_id)")];
        case "person":
          return [value("(select lower(u.name) from users u where u.id = v.user_id)")];
        case "checkbox":
          return [value("v.boolean_value")];
        default:
          return [];
      }
    }
    switch (field.id) {
      case "project":
        return [sql`(select p.key from projects p where p.id = ${workItems.projectId})`];
      case "key":
        return [sql`(select p.key from projects p where p.id = ${workItems.projectId})`, sql`${workItems.number}`];
      case "type":
        return [sql`(select lower(t.name) from item_types t where t.id = ${workItems.itemTypeId})`];
      case "status":
        return [
          sql`(select case s.category when 'todo' then 0 when 'in_progress' then 1 else 2 end from workflow_statuses s where s.id = ${workItems.statusId})`,
          sql`(select s.position from workflow_statuses s where s.id = ${workItems.statusId})`,
        ];
      case "status category":
        return [sql`(select case s.category when 'todo' then 0 when 'in_progress' then 1 else 2 end from workflow_statuses s where s.id = ${workItems.statusId})`];
      case "resolution":
        return [sql`(select lower(r.name) from resolutions r where r.id = ${workItems.resolutionId})`];
      case "priority":
        return [sql`(select pr.rank from priorities pr where pr.id = ${workItems.priorityId})`];
      case "assignee":
        return [sql`(select lower(u.name) from users u where u.id = ${workItems.assigneeUserId})`];
      case "reporter":
        return [sql`(select lower(u.name) from users u where u.id = ${workItems.reporterUserId})`];
      case "sprint":
        return [sql`(select lower(s.name) from sprints s where s.id = ${effectiveSprint})`];
      case "estimate":
        return [sql`${workItems.estimate}`];
      case "due":
        return [sql`${workItems.dueDate}`];
      case "start":
        return [sql`${workItems.startDate}`];
      case "created":
        return [sql`${workItems.createdAt}`];
      case "updated":
        return [sql`${workItems.updatedAt}`];
      case "summary":
        return [sql`lower(${workItems.summary})`];
      default:
        return [];
    }
  }

  /** Relevance: how well the item's entries match the filter's text conditions (D8). */
  rank(node: CheckedNode | null): SQL | null {
    const words = collectWords(node);
    if (words.length === 0) return null;
    const parts = words.map(
      (text) =>
        sql`coalesce((select max(ts_rank(e.vector, ${this.query(text)})) from item_search_entries e where e.item_id = ${id}), 0)`,
    );
    return sql.join(parts, sql` + `);
  }
}

/** The words of `~` conditions not under `not`, for ranking. */
function collectWords(node: CheckedNode | null): string[] {
  if (!node || node.kind === "not") return [];
  if (node.kind === "condition") {
    const value = node.values[0];
    return node.operator === "~" && node.field.definition.kind === "words" && value?.kind === "words" ? [value.text] : [];
  }
  return node.items.flatMap(collectWords);
}

const KEY_ORDER = [sql`(select p.key from projects p where p.id = ${workItems.projectId})`, sql`${workItems.number}`];

function direction(value: SQL, descending: boolean): SQL {
  return descending ? sql`${value} desc nulls last` : sql`${value} asc nulls last`;
}

/** The organization's custom fields that filters may name: not retired (D2). */
export async function filterableFields(tx: Transaction, organizationId: string): Promise<CustomFieldInfo[]> {
  return tx
    .select({ id: customFields.id, name: customFields.name, type: customFields.type })
    .from(customFields)
    .where(and(eq(customFields.organizationId, organizationId), isNull(customFields.retiredAt)));
}

/** Parses, checks and compiles a filter's text. Throws `FilterError` for a mistake (D7). */
export async function compileFilter(
  ctx: FilterContext,
  input: string | ParsedFilter,
  custom?: CustomFieldInfo[],
): Promise<CompiledFilter> {
  const parsed = typeof input === "string" ? parseFilter(input) : input;
  const checked = checkFilter(parsed, custom ?? (await filterableFields(ctx.tx, ctx.organizationId)), ctx.today);
  const compiler = new Compiler(ctx);
  const where = checked.where ? await compiler.node(checked.where) : TRUE;
  return {
    checked,
    where,
    orderBy: orderFor(compiler, checked.orderBy, checked.where),
    hiddenReferences: compiler.hiddenReferences,
  };
}

function orderFor(compiler: Compiler, terms: readonly CheckedSort[], where: CheckedNode | null): SQL[] {
  if (terms.length > 0) {
    return [
      ...terms.flatMap((term) => compiler.sortValue(term.field).map((value) => direction(value, term.descending))),
      ...KEY_ORDER.map((value) => direction(value, false)),
    ];
  }
  const rank = compiler.rank(where);
  return [
    ...(rank ? [sql`${rank} desc`] : [direction(sql`${workItems.updatedAt}`, true)]),
    ...KEY_ORDER.map((value) => direction(value, false)),
  ];
}

/** Whether a compiled filter's text conditions are used, for "Search index is being built" (D13). */
export function usesText(checked: CheckedFilter): boolean {
  const visit = (node: CheckedNode | null): boolean =>
    !node
      ? false
      : node.kind === "condition"
        ? node.field.definition.kind === "words"
        : node.kind === "not"
          ? visit(node.item)
          : node.items.some(visit);
  return visit(checked.where);
}
