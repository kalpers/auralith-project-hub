import { describe, expect, it } from "vitest";

import {
  builderConditions,
  closest,
  conditionsOf,
  describePosition,
  FilterError,
  formatCondition,
  formatFilter,
  MAX_CONDITIONS,
  MAX_DEPTH,
  MAX_FILTER_TEXT,
  parseFilter,
  quote,
  tokenize,
  withOrderBy,
  type Condition,
} from "./filter-language";

/** The error a text gives, with where it is. */
function problem(text: string): { message: string; start: number } {
  try {
    parseFilter(text);
  } catch (error) {
    if (error instanceof FilterError) return { message: error.message, start: error.start };
    throw error;
  }
  throw new Error(`"${text}" parsed`);
}

const fields = (text: string) => conditionsOf(parseFilter(text).where).map((c) => `${c.field.name} ${c.operator} ${c.values.map((v) => v.text).join("|")}`.trim());

describe("the filter language (Phase 14 D1 to D3)", () => {
  it("reads conditions joined by and, or and not, with and binding tighter", () => {
    const { where } = parseFilter("project = WEB and status != Done or not assignee is empty");
    expect(where?.kind).toBe("or");
    if (where?.kind !== "or") return;
    expect(where.items[0].kind).toBe("and");
    expect(where.items[1].kind).toBe("not");
  });

  it("reads every operator, lists and empty checks", () => {
    expect(fields('due < today and due >= -7d and estimate <= 3 and estimate > 1 and summary ~ "login" and text !~ crash')).toEqual([
      "due < today",
      "due >= -7d",
      "estimate <= 3",
      "estimate > 1",
      "summary ~ login",
      "text !~ crash",
    ]);
    expect(fields("status in (Open, \"In review\") and priority not in (Low)")).toEqual([
      "status in Open|In review",
      "priority not in Low",
    ]);
    expect(fields("resolution is empty and label is not empty")).toEqual(["resolution is empty", "label is not empty"]);
  });

  it("matches keywords and field names in any case, and keeps values as written", () => {
    expect(fields("PROJECT = web AND Status = Done")).toEqual(["project = web", "status = Done"]);
  });

  it("reads status category as one field, and quoted names as custom fields", () => {
    const [category, custom] = conditionsOf(parseFilter('status category = done and "Team name" = Core').where);
    expect(category.field).toMatchObject({ name: "status category", quoted: false });
    expect(custom.field).toMatchObject({ name: "Team name", quoted: true });
  });

  it("keeps quoted text whole, with its escapes, and needs quotes for a keyword as a value", () => {
    const [condition] = conditionsOf(parseFilter('summary ~ "say \\"and\\" \\\\ or"').where);
    expect(condition.values[0]).toMatchObject({ text: 'say "and" \\ or', quoted: true });
    expect(problem("label = and").message).toBe('Put "and" in quotes to use it as a value.');
    expect(fields('label = "and"')).toEqual(["label = and"]);
  });

  it("reads order by with directions, and remembers where it starts", () => {
    const parsed = parseFilter("project = WEB order by priority desc, created");
    expect(parsed.orderBy.map((term) => [term.field.name, term.descending])).toEqual([
      ["priority", true],
      ["created", false],
    ]);
    expect(parsed.orderStart).toBe("project = WEB ".length);
    expect(parseFilter("order by updated").where).toBeNull();
    expect(parseFilter("").where).toBeNull();
  });

  it("says what it expected and where, for mistakes", () => {
    expect(problem("project =")).toEqual({ message: 'Expected a value, found the end.', start: 9 });
    expect(problem("project WEB")).toEqual({ message: 'Expected an operator after project, found "WEB".', start: 8 });
    expect(problem("(status = Done")).toMatchObject({ message: 'Expected ")", found the end.' });
    expect(problem("status = Done order priority")).toMatchObject({ message: 'Expected "by" after "order", found "priority".' });
    expect(problem('summary ~ "open')).toMatchObject({ message: 'Close the quoted text with another ".', start: 10 });
    expect(problem("status ! Done")).toMatchObject({ message: "Use != or !~ after a field." });
    expect(problem("status = Done status = Open")).toMatchObject({ message: 'Expected "and", "or" or "order by", found "status".' });
    expect(problem("status in Done")).toMatchObject({ message: 'Expected "(" and a list of values, found "Done".' });
  });

  it("limits length, conditions and depth", () => {
    expect(() => tokenize("x".repeat(MAX_FILTER_TEXT + 1))).toThrow(FilterError);
    const many = Array.from({ length: MAX_CONDITIONS + 1 }, (_, i) => `label = l${i}`).join(" and ");
    expect(problem(many).message).toBe(`A filter can hold up to ${MAX_CONDITIONS} conditions.`);
    const deep = `${"(".repeat(MAX_DEPTH)}label = x${")".repeat(MAX_DEPTH)}`;
    expect(problem(deep).message).toBe(`Brackets can be up to ${MAX_DEPTH} deep.`);
    expect(() => parseFilter(`${"(".repeat(MAX_DEPTH - 1)}label = x${")".repeat(MAX_DEPTH - 1)}`)).not.toThrow();
  });

  it("gives line and column for an offset", () => {
    expect(describePosition("status = Done\nand label =", 0)).toEqual({ line: 1, column: 1 });
    expect(describePosition("status = Done\nand label =", 18)).toEqual({ line: 2, column: 5 });
  });
});

describe("writing filters back (D8, D19)", () => {
  it("quotes only what needs it", () => {
    expect(quote("Done")).toBe("Done");
    expect(quote("In review")).toBe('"In review"');
    expect(quote("or")).toBe('"or"');
    expect(quote('say "hi"')).toBe('"say \\"hi\\""');
  });

  it("formats a parsed filter so that it reads back the same", () => {
    const text = 'project = WEB and (status in (Open, "In review") or not label is empty) order by priority desc';
    const formatted = formatFilter(parseFilter(text));
    expect(formatted).toBe(text);
    expect(formatFilter(parseFilter(formatted))).toBe(formatted);
  });

  it("replaces only the order by when a header is chosen", () => {
    const field = { name: "due", quoted: false, start: 0, end: 0 };
    expect(withOrderBy("project = WEB  order by priority", [{ field, descending: true }])).toBe("project = WEB order by due desc");
    expect(withOrderBy("", [{ field, descending: false }])).toBe("order by due");
    expect(withOrderBy("project =", [{ field, descending: false }])).toBe("project =");
  });

  it("shows the builder only for conditions joined by and", () => {
    expect(builderConditions(parseFilter("").where)).toEqual([]);
    expect(builderConditions(parseFilter("status = Done and label = x").where)).toHaveLength(2);
    expect(builderConditions(parseFilter("status = Done or label = x").where)).toBeNull();
    expect(builderConditions(parseFilter("not status = Done").where)).toBeNull();
    const condition: Pick<Condition, "field" | "operator" | "values"> = {
      field: { name: "Team", quoted: true, start: 0, end: 0 },
      operator: "in",
      values: [
        { text: "Core", quoted: false, start: 0, end: 0 },
        { text: "Web app", quoted: false, start: 0, end: 0 },
      ],
    };
    expect(formatCondition(condition)).toBe('"Team" in (Core, "Web app")');
  });

  it("suggests a close name for a typo", () => {
    expect(closest("staus", ["status", "summary"])).toBe("status");
    expect(closest("zzzzzz", ["status"])).toBeNull();
  });
});

describe("components and versions (Phase 15 D22)", () => {
  it("reads fix version and affects version as one field each", () => {
    const [fix, affects, component] = conditionsOf(
      parseFilter('fix version = "1.0" and affects version is empty and component in (Web, API)').where,
    );
    expect(fix.field).toMatchObject({ name: "fix version", quoted: false });
    expect(affects.field).toMatchObject({ name: "affects version", quoted: false });
    expect(component.field).toMatchObject({ name: "component", quoted: false });
  });

  it("keeps a field called fix or affects on its own when version doesn't follow", () => {
    const [fix] = conditionsOf(parseFilter('"fix" = yes').where);
    expect(fix.field).toMatchObject({ name: "fix", quoted: true });
  });
});
