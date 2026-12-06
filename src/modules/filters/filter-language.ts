/**
 * The filter language (8.1, Phase 14 D1 to D8): its words, its grammar and its typed tree. Pure, so
 * the server, the filter builder in the browser and the unit tests share it. The tree is checked
 * against the field table (`filter-fields.ts`) and compiled to parameterized SQL (`compile.ts`);
 * text the person types only ever becomes a parameter (`README.md` 7.11).
 *
 * ```text
 * filter    := [expr] [ORDER BY sort ("," sort)*]
 * expr      := and (OR and)*
 * and       := unary (AND unary)*
 * unary     := NOT unary | "(" expr ")" | condition
 * condition := field op value | field [NOT] IN list | field IS [NOT] EMPTY
 * field     := word | "status category" | "fix version" | "affects version" | "quoted name"
 * list      := "(" value ("," value)* ")"
 * sort      := field [ASC | DESC]
 * ```
 */

export const MAX_FILTER_TEXT = 2000;
export const MAX_CONDITIONS = 50;
export const MAX_DEPTH = 5;
export const MAX_LIST_VALUES = 100;
export const MAX_SORTS = 5;

export const OPERATORS = ["=", "!=", "<", "<=", ">", ">=", "~", "!~", "in", "not in", "is empty", "is not empty"] as const;
export type Operator = (typeof OPERATORS)[number];

/** Words with a meaning of their own, matched in any case. As a value they need quotes. */
export const KEYWORDS = ["and", "or", "not", "in", "is", "empty", "order", "by", "asc", "desc"] as const;

/** Fields written as two words, by their first word. Either word alone is still a field name of its own. */
const TWO_WORD_FIELDS: Readonly<Record<string, string>> = {
  status: "category",
  fix: "version",
  affects: "version",
};

export type Span = { start: number; end: number };
export type FilterValue = Span & { text: string; quoted: boolean };
/** A field as written: `name` in lowercase unless quoted. */
export type FieldName = Span & { name: string; quoted: boolean };
export type Condition = Span & {
  kind: "condition";
  field: FieldName;
  operator: Operator;
  values: FilterValue[];
};
export type FilterNode =
  | Condition
  | { kind: "and" | "or"; items: FilterNode[] }
  | { kind: "not"; item: FilterNode };
export type SortTerm = { field: FieldName; descending: boolean };
export type ParsedFilter = {
  where: FilterNode | null;
  orderBy: SortTerm[];
  /** Where `order by` starts in the text, so a column header can replace it (D8). */
  orderStart: number | null;
};

/** A mistake in a filter, with where it is (D7). Its message is safe to show as plain text. */
export class FilterError extends Error {
  constructor(
    message: string,
    readonly start: number,
    readonly end: number,
  ) {
    super(message);
    this.name = "FilterError";
  }
}

/** "Line 1, column 5" for an offset in the text. */
export function describePosition(text: string, offset: number): { line: number; column: number } {
  const before = [...text.slice(0, Math.max(0, offset))];
  let line = 1;
  let column = 1;
  for (const char of before) {
    if (char === "\n") {
      line += 1;
      column = 1;
    } else column += 1;
  }
  return { line, column };
}

type Token = Span & {
  type: "word" | "string" | "op" | "lparen" | "rparen" | "comma" | "end";
  text: string;
};

const PUNCTUATION = new Set(["(", ")", ",", "=", "!", "<", ">", "~", '"']);

function isSpace(char: string): boolean {
  return /\s/u.test(char);
}

/** Splits text into tokens. Quoted text keeps every character; `\"` and `\\` are its escapes. */
export function tokenize(text: string): Token[] {
  if (text.length > MAX_FILTER_TEXT) {
    throw new FilterError(`A filter can be up to ${MAX_FILTER_TEXT} characters.`, MAX_FILTER_TEXT, text.length);
  }
  const tokens: Token[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (isSpace(char)) {
      at += 1;
      continue;
    }
    const start = at;
    if (char === "(" || char === ")" || char === ",") {
      tokens.push({ type: char === "(" ? "lparen" : char === ")" ? "rparen" : "comma", text: char, start, end: at + 1 });
      at += 1;
      continue;
    }
    if (char === '"') {
      let value = "";
      at += 1;
      let closed = false;
      while (at < text.length) {
        const next = text[at];
        if (next === "\\" && (text[at + 1] === '"' || text[at + 1] === "\\")) {
          value += text[at + 1];
          at += 2;
          continue;
        }
        if (next === '"') {
          closed = true;
          at += 1;
          break;
        }
        value += next;
        at += 1;
      }
      if (!closed) throw new FilterError("Close the quoted text with another \".", start, text.length);
      tokens.push({ type: "string", text: value, start, end: at });
      continue;
    }
    const two = text.slice(at, at + 2);
    if (two === "!=" || two === "<=" || two === ">=" || two === "!~") {
      tokens.push({ type: "op", text: two, start, end: at + 2 });
      at += 2;
      continue;
    }
    if (char === "=" || char === "<" || char === ">" || char === "~") {
      tokens.push({ type: "op", text: char, start, end: at + 1 });
      at += 1;
      continue;
    }
    if (char === "!") throw new FilterError("Use != or !~ after a field.", start, start + 1);
    while (at < text.length && !isSpace(text[at]) && !PUNCTUATION.has(text[at])) at += 1;
    tokens.push({ type: "word", text: text.slice(start, at), start, end: at });
  }
  tokens.push({ type: "end", text: "", start: text.length, end: text.length });
  return tokens;
}

const isKeyword = (token: Token, keyword: (typeof KEYWORDS)[number]) =>
  token.type === "word" && token.text.toLowerCase() === keyword;

const anyKeyword = (token: Token) =>
  token.type === "word" && (KEYWORDS as readonly string[]).includes(token.text.toLowerCase());

class Parser {
  private at = 0;
  private conditions = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.at + offset, this.tokens.length - 1)];
  }

  private next(): Token {
    const token = this.peek();
    if (token.type !== "end") this.at += 1;
    return token;
  }

  private expected(what: string, token = this.peek()): never {
    const found = token.type === "end" ? "the end" : `"${token.text}"`;
    throw new FilterError(`Expected ${what}, found ${found}.`, token.start, Math.max(token.end, token.start + 1));
  }

  parse(): ParsedFilter {
    let where: FilterNode | null = null;
    if (this.peek().type !== "end" && !isKeyword(this.peek(), "order")) where = this.or(1);
    let orderBy: SortTerm[] = [];
    let orderStart: number | null = null;
    if (isKeyword(this.peek(), "order")) {
      orderStart = this.next().start;
      if (!isKeyword(this.peek(), "by")) this.expected('"by" after "order"');
      this.next();
      orderBy = this.sorts();
    }
    if (this.peek().type !== "end") {
      this.expected(where ? '"and", "or" or "order by"' : "a condition");
    }
    return { where, orderBy, orderStart };
  }

  private sorts(): SortTerm[] {
    const terms: SortTerm[] = [];
    for (;;) {
      const field = this.field();
      let descending = false;
      if (isKeyword(this.peek(), "asc")) this.next();
      else if (isKeyword(this.peek(), "desc")) {
        this.next();
        descending = true;
      }
      terms.push({ field, descending });
      if (terms.length > MAX_SORTS) {
        throw new FilterError(`Sort by up to ${MAX_SORTS} fields.`, field.start, field.end);
      }
      if (this.peek().type !== "comma") return terms;
      this.next();
    }
  }

  private or(depth: number): FilterNode {
    const items = [this.and(depth)];
    while (isKeyword(this.peek(), "or")) {
      this.next();
      items.push(this.and(depth));
    }
    return items.length === 1 ? items[0] : { kind: "or", items };
  }

  private and(depth: number): FilterNode {
    const items = [this.unary(depth)];
    while (isKeyword(this.peek(), "and")) {
      this.next();
      items.push(this.unary(depth));
    }
    return items.length === 1 ? items[0] : { kind: "and", items };
  }

  private unary(depth: number): FilterNode {
    const token = this.peek();
    if (isKeyword(token, "not")) {
      this.next();
      return { kind: "not", item: this.unary(depth) };
    }
    if (token.type === "lparen") {
      if (depth >= MAX_DEPTH) {
        throw new FilterError(`Brackets can be up to ${MAX_DEPTH} deep.`, token.start, token.end);
      }
      this.next();
      const inner = this.or(depth + 1);
      if (this.peek().type !== "rparen") this.expected('")"');
      this.next();
      return inner;
    }
    return this.condition();
  }

  private field(): FieldName {
    const token = this.peek();
    if (token.type === "string") {
      this.next();
      if (token.text.trim() === "") throw new FilterError("A field name can't be empty.", token.start, token.end);
      return { name: token.text, quoted: true, start: token.start, end: token.end };
    }
    if (token.type !== "word" || anyKeyword(token)) this.expected("a field");
    this.next();
    const name = token.text.toLowerCase();
    // Fields of two words: 8.1's example, and versions (Phase 15 D21).
    const second = Object.hasOwn(TWO_WORD_FIELDS, name) ? TWO_WORD_FIELDS[name] : undefined;
    if (second && this.peek().type === "word" && this.peek().text.toLowerCase() === second) {
      const end = this.next().end;
      return { name: `${name} ${second}`, quoted: false, start: token.start, end };
    }
    return { name, quoted: false, start: token.start, end: token.end };
  }

  private value(): FilterValue {
    const token = this.peek();
    if (token.type === "string") {
      this.next();
      return { text: token.text, quoted: true, start: token.start, end: token.end };
    }
    if (token.type === "word") {
      if (anyKeyword(token)) {
        throw new FilterError(
          `Put "${token.text}" in quotes to use it as a value.`,
          token.start,
          token.end,
        );
      }
      this.next();
      return { text: token.text, quoted: false, start: token.start, end: token.end };
    }
    return this.expected("a value");
  }

  private list(): FilterValue[] {
    if (this.peek().type !== "lparen") this.expected('"(" and a list of values');
    this.next();
    const values = [this.value()];
    while (this.peek().type === "comma") {
      this.next();
      values.push(this.value());
      if (values.length > MAX_LIST_VALUES) {
        const last = values[values.length - 1];
        throw new FilterError(`A list can hold up to ${MAX_LIST_VALUES} values.`, last.start, last.end);
      }
    }
    if (this.peek().type !== "rparen") this.expected('"," or ")"');
    this.next();
    return values;
  }

  private condition(): Condition {
    const field = this.field();
    this.conditions += 1;
    if (this.conditions > MAX_CONDITIONS) {
      throw new FilterError(`A filter can hold up to ${MAX_CONDITIONS} conditions.`, field.start, field.end);
    }
    const token = this.peek();
    let operator: Operator;
    let values: FilterValue[] = [];
    if (token.type === "op") {
      this.next();
      operator = token.text as Operator;
      values = [this.value()];
    } else if (isKeyword(token, "in")) {
      this.next();
      operator = "in";
      values = this.list();
    } else if (isKeyword(token, "not") && isKeyword(this.peek(1), "in")) {
      this.next();
      this.next();
      operator = "not in";
      values = this.list();
    } else if (isKeyword(token, "is")) {
      this.next();
      let negated = false;
      if (isKeyword(this.peek(), "not")) {
        this.next();
        negated = true;
      }
      if (!isKeyword(this.peek(), "empty")) this.expected('"empty"');
      this.next();
      operator = negated ? "is not empty" : "is empty";
    } else {
      return this.expected(`an operator after ${field.quoted ? `"${field.name}"` : field.name}`);
    }
    const end = values.length > 0 ? values[values.length - 1].end : this.tokens[this.at - 1].end;
    return { kind: "condition", field, operator, values, start: field.start, end };
  }
}

/** Parses a filter. Throws `FilterError` with a position for anything it can't read. */
export function parseFilter(text: string): ParsedFilter {
  return new Parser(tokenize(text)).parse();
}

/** Every condition in a tree, in order. */
export function conditionsOf(node: FilterNode | null): Condition[] {
  if (!node) return [];
  if (node.kind === "condition") return [node];
  if (node.kind === "not") return conditionsOf(node.item);
  return node.items.flatMap(conditionsOf);
}

const WORD = /^[^\s()=,!<>~"]+$/u;

/** A value or name as written in the language, quoted when it needs to be. */
export function quote(text: string, force = false): string {
  if (!force && WORD.test(text) && !(KEYWORDS as readonly string[]).includes(text.toLowerCase())) return text;
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function formatField(field: Pick<FieldName, "name" | "quoted">): string {
  return field.quoted ? quote(field.name, true) : field.name;
}

function formatValues(values: readonly Pick<FilterValue, "text" | "quoted">[]): string[] {
  return values.map((value) => (value.quoted ? quote(value.text, true) : quote(value.text)));
}

/** A condition as text. */
export function formatCondition(condition: Pick<Condition, "field" | "operator" | "values">): string {
  const field = formatField(condition.field);
  const values = formatValues(condition.values);
  switch (condition.operator) {
    case "is empty":
    case "is not empty":
      return `${field} ${condition.operator}`;
    case "in":
    case "not in":
      return `${field} ${condition.operator} (${values.join(", ")})`;
    default:
      return `${field} ${condition.operator} ${values[0] ?? '""'}`;
  }
}

function formatNode(node: FilterNode, parent: "and" | "or" | "not" | null): string {
  switch (node.kind) {
    case "condition":
      return formatCondition(node);
    case "not":
      return `not ${formatNode(node.item, "not")}`;
    case "and":
    case "or": {
      const text = node.items.map((item) => formatNode(item, node.kind)).join(` ${node.kind} `);
      return parent === null || (parent === "or" && node.kind === "and") ? text : `(${text})`;
    }
  }
}

export function formatOrderBy(terms: readonly SortTerm[]): string {
  return terms.length === 0
    ? ""
    : `order by ${terms.map((term) => `${formatField(term.field)}${term.descending ? " desc" : ""}`).join(", ")}`;
}

/** A tree as text, the form the builder writes (D19). */
export function formatFilter(filter: Pick<ParsedFilter, "where" | "orderBy">): string {
  return [filter.where ? formatNode(filter.where, null) : "", formatOrderBy(filter.orderBy)]
    .filter(Boolean)
    .join(" ");
}

/**
 * The text with its `order by` replaced, keeping what the person wrote before it (D8). Text that
 * doesn't parse is returned unchanged.
 */
export function withOrderBy(text: string, terms: readonly SortTerm[]): string {
  let parsed: ParsedFilter;
  try {
    parsed = parseFilter(text);
  } catch {
    return text;
  }
  const base = (parsed.orderStart === null ? text : text.slice(0, parsed.orderStart)).trimEnd();
  return [base, formatOrderBy(terms)].filter(Boolean).join(" ");
}

/**
 * The conditions of a filter the builder can show: none, one, or several joined by `and` (D19).
 * Null when it uses `or`, `not` or brackets around them.
 */
export function builderConditions(where: FilterNode | null): Condition[] | null {
  if (!where) return [];
  if (where.kind === "condition") return [where];
  if (where.kind === "and" && where.items.every((item) => item.kind === "condition")) {
    return where.items as Condition[];
  }
  return null;
}

/** How far apart two words are, for "did you mean" (D7). */
export function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const saved = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = saved;
    }
  }
  return row[b.length];
}

/** The closest name within two edits, or null. */
export function closest(word: string, names: readonly string[]): string | null {
  let best: string | null = null;
  let bestDistance = 3;
  for (const name of names) {
    const distance = editDistance(word.toLowerCase(), name.toLowerCase());
    if (distance < bestDistance) {
      best = name;
      bestDistance = distance;
    }
  }
  return best;
}
