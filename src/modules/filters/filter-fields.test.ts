import { describe, expect, it } from "vitest";

import {
  checkedConditions,
  checkFilter,
  customFieldDefinition,
  DEFAULT_COLUMNS,
  FIELD_DEFINITIONS,
  MAX_COLUMNS,
  parseColumns,
  parseDayValue,
  searchesText,
  STANDARD_FIELDS,
  type CustomFieldInfo,
} from "./filter-fields";
import { FilterError, parseFilter } from "./filter-language";

const TODAY = "2026-12-05";
const custom: CustomFieldInfo[] = [
  { id: "00000000-0000-4000-8000-000000000001", name: "Team", type: "single-choice" },
  { id: "00000000-0000-4000-8000-000000000002", name: "Notes", type: "long-text" },
  { id: "00000000-0000-4000-8000-000000000003", name: "Status", type: "short-text" },
];

const check = (text: string) => checkFilter(parseFilter(text), custom, TODAY);
function problem(text: string): string {
  try {
    check(text);
  } catch (error) {
    if (error instanceof FilterError) return error.message;
    throw error;
  }
  throw new Error(`"${text}" passed`);
}

describe("fields and values (Phase 14 D2 to D4)", () => {
  it("reads dates as days, today, and days or weeks from today", () => {
    expect(parseDayValue("today", TODAY)).toBe(TODAY);
    expect(parseDayValue("-7d", TODAY)).toBe("2026-11-28");
    expect(parseDayValue("+2w", TODAY)).toBe("2026-12-19");
    expect(parseDayValue("2027-01-31", TODAY)).toBe("2027-01-31");
    expect(parseDayValue("2027-02-30", TODAY)).toBeNull();
    expect(parseDayValue("+999999d", TODAY)).toBeNull();
    expect(parseDayValue("soon", TODAY)).toBeNull();
  });

  it("checks values by the field's kind", () => {
    const [due, estimate, restricted, category, key, me, sprint] = checkedConditions(
      check("due < -1w and estimate = 2.5 and restricted = no and status category = \"in progress\" and parent = web-12 and assignee = me and sprint = active").where,
    );
    expect(due.values[0]).toMatchObject({ kind: "day", day: "2026-11-28" });
    expect(estimate.values[0]).toMatchObject({ kind: "number", value: "2.5" });
    expect(restricted.values[0]).toMatchObject({ kind: "boolean", value: false });
    expect(category.values[0]).toMatchObject({ kind: "category", value: "in_progress" });
    expect(key.values[0]).toMatchObject({ kind: "key", text: "WEB-12" });
    expect(me.values[0]).toMatchObject({ kind: "me" });
    expect(sprint.values[0]).toMatchObject({ kind: "sprint-state", value: "active" });
  });

  it("refuses values of the wrong form, and operators a field doesn't take", () => {
    expect(problem("due = tomorrow")).toBe("Due needs a date such as 2026-12-31, today or -7d.");
    expect(problem("estimate = lots")).toBe("Estimate needs a number.");
    expect(problem("restricted = maybe")).toBe("Restricted is yes or no.");
    expect(problem("parent = 12")).toBe('"12" isn\'t an item key such as WEB-12.');
    expect(problem("summary = login")).toBe("Summary can't use =. It takes ~, !~.");
    expect(problem("project ~ WEB")).toBe("Project can't use ~. It takes =, !=, in, not in.");
  });

  it("finds standard fields first, quoted names among custom fields first, and suggests near misses", () => {
    const [plain, quoted, team] = checkedConditions(check('status = Done and "Status" = x and team = Core').where);
    expect(plain.field).toMatchObject({ kind: "standard", id: "status" });
    expect(quoted.field).toMatchObject({ kind: "custom", name: "Status" });
    expect(team.field).toMatchObject({ kind: "custom", name: "Team" });
    expect(problem("staus = Done")).toBe('Unknown field "staus". Did you mean status?');
    expect(problem("nothing = x")).toBe('Unknown field "nothing".');
  });

  it("allows only empty checks on long text, and sorts only sortable fields", () => {
    expect(() => check('"Notes" is empty')).not.toThrow();
    expect(problem('"Notes" ~ hello')).toContain("can't use ~");
    expect(problem("project = WEB order by label")).toBe("Lists can't be sorted by Labels.");
    expect(check("order by priority desc, \"Team\"").orderBy).toHaveLength(2);
  });

  it("knows when a filter searches text, so it ranks by relevance", () => {
    expect(searchesText(parseFilter('text ~ "login" and project = WEB'))).toBe(true);
    expect(searchesText(parseFilter('text !~ "login"'))).toBe(false);
  });

  it("offers every field but text, description and comments as a column, and custom fields but long text", () => {
    const columns = STANDARD_FIELDS.filter((field) => FIELD_DEFINITIONS[field].column);
    expect(columns).not.toContain("text");
    expect(columns).not.toContain("description");
    expect(columns).not.toContain("comment");
    expect(customFieldDefinition("Notes", "long-text").column).toBe(false);
    expect(customFieldDefinition("Team", "single-choice").column).toBe(true);
  });

  it("reads columns from an address: known, no repeats, at most 20, else the defaults", () => {
    expect(parseColumns(null)).toEqual(DEFAULT_COLUMNS);
    expect(parseColumns("key,nonsense,key,text,field:00000000-0000-4000-8000-000000000001,field:bad")).toEqual([
      "key",
      "field:00000000-0000-4000-8000-000000000001",
    ]);
    const many = Array.from({ length: 30 }, (_, i) => `field:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(parseColumns(many)).toHaveLength(MAX_COLUMNS);
  });
});

describe("components and versions (Phase 15 D22)", () => {
  it("checks version states and names, and component names", () => {
    const [released, named, component] = checkedConditions(
      check('fix version = released and affects version = "2.0" and component = Web').where,
    );
    expect(released.values[0]).toMatchObject({ kind: "version-state", value: "released" });
    expect(named.values[0]).toMatchObject({ kind: "name", text: "2.0" });
    expect(component.values[0]).toMatchObject({ kind: "name", text: "Web" });
    expect(check("fix version is empty and component is not empty").where).toBeTruthy();
  });

  it("shows them as columns but doesn't sort by them", () => {
    for (const field of ["component", "fix version", "affects version"] as const) {
      expect(STANDARD_FIELDS).toContain(field);
      expect(FIELD_DEFINITIONS[field]).toMatchObject({ sortable: false, column: true });
    }
    expect(problem("project = WEB order by fix version")).toMatch(/sort/i);
  });
});
