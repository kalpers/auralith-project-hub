/**
 * Rich text, schema version 2 (2.4, Phase 5 C3, D11, D12; Phase 11 D17): what descriptions and long
 * text fields may hold. Adapted from the Knowledge Hub's content validator, without its macros,
 * panels, media, embeds or diagrams. Every save is parsed here on the server. Parsing returns a
 * normalized copy holding only what the schema allows; anything else is refused.
 *
 * Version 2 is version 1 plus images, each showing an attachment of the same item. Version 1 content
 * is a subset of it and is read as stored; nothing stored is ever rewritten (`README.md` 4). A later
 * version that isn't a superset gets its own parser.
 */

export const CONTENT_SCHEMA = 2;
/** Every schema version this code reads. */
export const READABLE_SCHEMAS = [1, 2] as const;
export const MAX_IMAGES = 100;
export const MAX_ALT_TEXT = 500;
/** An image's width, as a share of the text's width (D17). */
export const IMAGE_WIDTHS = [25, 50, 75, 100] as const;
export type ImageWidth = (typeof IMAGE_WIDTHS)[number];
export const MAX_CONTENT_BYTES = 256 * 1024;
const MAX_DEPTH = 50;
export const MAX_TABLE_ROWS = 100;
export const MAX_TABLE_COLUMNS = 20;
const MAX_LINK = 2000;
const MAX_MENTIONS = 100;
const MAX_COLUMN_WIDTH = 2000;

/** Highlighting names offered for code blocks. */
export const CODE_LANGUAGES = [
  "bash",
  "c",
  "cpp",
  "csharp",
  "css",
  "diff",
  "go",
  "graphql",
  "html",
  "java",
  "javascript",
  "json",
  "kotlin",
  "markdown",
  "php",
  "python",
  "ruby",
  "rust",
  "shell",
  "sql",
  "swift",
  "typescript",
  "xml",
  "yaml",
] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

export type Mark =
  | { type: "bold" | "italic" | "underline" | "strike" | "code" }
  | { type: "link"; attrs: { href: string } };

export type Inline =
  | { type: "text"; text: string; marks?: Mark[] }
  | { type: "hardBreak" }
  | { type: "mention"; attrs: { id: string } };

export type Cell = {
  type: "tableCell" | "tableHeader";
  attrs: { colspan: 1; rowspan: 1; colwidth: number[] | null };
  content: Block[];
};

export type Block =
  | { type: "paragraph"; content?: Inline[] }
  | { type: "heading"; attrs: { level: 1 | 2 | 3 | 4 }; content?: Inline[] }
  | { type: "bulletList"; content: ListItem[] }
  | { type: "orderedList"; attrs: { start: number }; content: ListItem[] }
  | { type: "taskList"; content: TaskItem[] }
  | { type: "codeBlock"; attrs: { language: CodeLanguage | null }; content?: PlainText[] }
  | { type: "horizontalRule" }
  | { type: "table"; content: { type: "tableRow"; content: Cell[] }[] }
  | { type: "image"; attrs: ImageAttrs };

/** Schema version 2 (Phase 11 D17): an attachment of the same item, checked when saved. */
export type ImageAttrs = { attachmentId: string; alt: string | null; width: ImageWidth | null };

export type ListItem = { type: "listItem"; content: Block[] };
export type TaskItem = { type: "taskItem"; attrs: { checked: boolean }; content: Block[] };
type PlainText = { type: "text"; text: string };

export type RichText = { type: "doc"; content: Block[] };

/** Why content was refused, for tests and logs. Screens show one general message. */
export class ContentError extends Error {
  constructor(readonly reason: string) {
    super(`Content refused: ${reason}`);
    this.name = "ContentError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Node = Record<string, unknown>;

function fail(reason: string): never {
  throw new ContentError(reason);
}

function asNode(value: unknown, where: string): Node {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(`${where}: not a node`);
  return value as Node;
}

/** Only these keys may be present; attributes the editor adds but we don't keep are listed as ignored. */
function onlyKeys(node: Node, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(node)) {
    if (!allowed.includes(key)) fail(`${where}: unknown key ${key}`);
  }
}

function attrsOf(node: Node, allowed: readonly string[], where: string): Node {
  if (node.attrs === undefined || node.attrs === null) return {};
  const attrs = asNode(node.attrs, `${where} attrs`);
  onlyKeys(attrs, allowed, `${where} attrs`);
  return attrs;
}

function listOf(value: unknown, where: string, required: boolean): unknown[] {
  if (value === undefined) {
    if (required) fail(`${where}: empty`);
    return [];
  }
  if (!Array.isArray(value)) fail(`${where}: content is not a list`);
  if (required && value.length === 0) fail(`${where}: empty`);
  return value;
}

/** A link address people can safely follow: web pages and email only. */
export function safeHref(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_LINK) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? value : null;
  } catch {
    return null;
  }
}

class Parser {
  mentions = 0;
  images = 0;

  image(node: Node): Block {
    onlyKeys(node, ["type", "attrs"], "image");
    const attrs = attrsOf(node, ["attachmentId", "alt", "width"], "image");
    if (typeof attrs.attachmentId !== "string" || !UUID.test(attrs.attachmentId)) fail("image: attachment");
    const alt = attrs.alt ?? null;
    if (alt !== null && (typeof alt !== "string" || [...alt].length > MAX_ALT_TEXT || alt.includes("\u0000"))) {
      fail("image: alt");
    }
    const width = attrs.width ?? null;
    if (width !== null && !IMAGE_WIDTHS.includes(width as ImageWidth)) fail("image: width");
    this.images += 1;
    if (this.images > MAX_IMAGES) fail("too many images");
    const text = typeof alt === "string" ? alt.trim() : "";
    return {
      type: "image",
      attrs: {
        attachmentId: attrs.attachmentId.toLowerCase(),
        alt: text === "" ? null : text,
        width: width as ImageWidth | null,
      },
    };
  }

  marks(value: unknown, where: string): Mark[] | undefined {
    if (value === undefined) return undefined;
    const seen = new Set<string>();
    const marks = listOf(value, where, false).map((raw): Mark => {
      const mark = asNode(raw, where);
      if (typeof mark.type !== "string" || seen.has(mark.type)) fail(`${where}: bad or repeated mark`);
      seen.add(mark.type);
      switch (mark.type) {
        case "bold":
        case "italic":
        case "underline":
        case "strike":
        case "code":
          onlyKeys(mark, ["type", "attrs"], where);
          attrsOf(mark, [], where);
          return { type: mark.type };
        case "link": {
          onlyKeys(mark, ["type", "attrs"], where);
          // The editor sends target, rel, class and title; the renderer sets its own (D13).
          const attrs = attrsOf(mark, ["href", "target", "rel", "class", "title"], where);
          const href = safeHref(attrs.href);
          if (!href) fail(`${where}: link address not allowed`);
          return { type: "link", attrs: { href } };
        }
        default:
          return fail(`${where}: unknown mark ${String(mark.type)}`);
      }
    });
    return marks.length > 0 ? marks : undefined;
  }

  text(node: Node, where: string, allowMarks: boolean): Inline & { type: "text" } {
    onlyKeys(node, allowMarks ? ["type", "text", "marks"] : ["type", "text"], where);
    if (typeof node.text !== "string" || node.text.length === 0) fail(`${where}: empty text`);
    // PostgreSQL can't store a NUL in JSON.
    if (node.text.includes("\u0000")) fail(`${where}: NUL in text`);
    const marks = allowMarks ? this.marks(node.marks, where) : undefined;
    return marks ? { type: "text", text: node.text, marks } : { type: "text", text: node.text };
  }

  inline(value: unknown, where: string): Inline[] | undefined {
    if (value === undefined) return undefined;
    const content = listOf(value, where, false).map((raw): Inline => {
      const node = asNode(raw, where);
      switch (node.type) {
        case "text":
          return this.text(node, where, true);
        case "hardBreak":
          onlyKeys(node, ["type", "marks"], where);
          return { type: "hardBreak" };
        case "mention": {
          onlyKeys(node, ["type", "attrs"], where);
          // The name is looked up when shown, so anonymizing works (D13).
          const attrs = attrsOf(node, ["id", "label", "mentionSuggestionChar"], where);
          if (typeof attrs.id !== "string" || !UUID.test(attrs.id)) fail(`${where}: bad mention`);
          this.mentions += 1;
          if (this.mentions > MAX_MENTIONS) fail("too many mentions");
          return { type: "mention", attrs: { id: attrs.id.toLowerCase() } };
        }
        default:
          return fail(`${where}: unknown inline ${String(node.type)}`);
      }
    });
    return content.length > 0 ? content : undefined;
  }

  blocks(value: unknown, where: string, depth: number, required: boolean): Block[] {
    if (depth > MAX_DEPTH) fail("too deep");
    return listOf(value, where, required).map((raw) => this.block(raw, where, depth + 1));
  }

  items<T extends "listItem" | "taskItem">(
    value: unknown,
    type: T,
    where: string,
    depth: number,
  ): (T extends "listItem" ? ListItem : TaskItem)[] {
    return listOf(value, where, true).map((raw) => {
      const node = asNode(raw, where);
      if (node.type !== type) fail(`${where}: expected ${type}`);
      onlyKeys(node, ["type", "attrs", "content"], where);
      const content = this.blocks(node.content, type, depth + 1, true);
      if (content[0].type !== "paragraph") fail(`${where}: an item starts with a paragraph`);
      if (type === "listItem") {
        attrsOf(node, [], where);
        return { type, content } as never;
      }
      const attrs = attrsOf(node, ["checked"], where);
      if (attrs.checked !== undefined && typeof attrs.checked !== "boolean") fail(`${where}: checked`);
      return { type, attrs: { checked: attrs.checked === true }, content } as never;
    });
  }

  table(node: Node, depth: number): Block {
    onlyKeys(node, ["type", "attrs", "content"], "table");
    attrsOf(node, [], "table");
    const rows = listOf(node.content, "table", true);
    if (rows.length > MAX_TABLE_ROWS) fail("too many table rows");
    let columns: number | undefined;
    return {
      type: "table",
      content: rows.map((raw) => {
        const row = asNode(raw, "table row");
        if (row.type !== "tableRow") fail("table: expected a row");
        onlyKeys(row, ["type", "attrs", "content"], "table row");
        attrsOf(row, [], "table row");
        const cells = listOf(row.content, "table row", true).map((rawCell): Cell => {
          const cell = asNode(rawCell, "table cell");
          if (cell.type !== "tableCell" && cell.type !== "tableHeader") fail("table: expected a cell");
          onlyKeys(cell, ["type", "attrs", "content"], "table cell");
          // The editor adds an alignment, which schema version 1 doesn't keep.
          const attrs = attrsOf(cell, ["colspan", "rowspan", "colwidth", "align"], "table cell");
          if (![undefined, null, "left", "center", "right"].includes(attrs.align as string)) {
            fail("table: alignment");
          }
          // Merged cells aren't offered, so every row has the same number of cells.
          if ((attrs.colspan ?? 1) !== 1 || (attrs.rowspan ?? 1) !== 1) fail("table: merged cells");
          const width = attrs.colwidth ?? null;
          if (
            width !== null &&
            !(
              Array.isArray(width) &&
              width.length === 1 &&
              Number.isInteger(width[0]) &&
              width[0] > 0 &&
              width[0] <= MAX_COLUMN_WIDTH
            )
          ) {
            fail("table: column width");
          }
          return {
            type: cell.type,
            attrs: { colspan: 1, rowspan: 1, colwidth: width as number[] | null },
            content: this.blocks(cell.content, "table cell", depth + 1, true),
          };
        });
        columns ??= cells.length;
        if (cells.length !== columns || columns > MAX_TABLE_COLUMNS) fail("table: columns");
        return { type: "tableRow", content: cells };
      }),
    };
  }

  block(raw: unknown, where: string, depth: number): Block {
    const node = asNode(raw, where);
    switch (node.type) {
      case "paragraph": {
        onlyKeys(node, ["type", "attrs", "content"], "paragraph");
        attrsOf(node, [], "paragraph");
        const content = this.inline(node.content, "paragraph");
        return content ? { type: "paragraph", content } : { type: "paragraph" };
      }
      case "heading": {
        onlyKeys(node, ["type", "attrs", "content"], "heading");
        const { level } = attrsOf(node, ["level"], "heading");
        if (level !== 1 && level !== 2 && level !== 3 && level !== 4) fail("heading: level");
        const content = this.inline(node.content, "heading");
        return content ? { type: "heading", attrs: { level }, content } : { type: "heading", attrs: { level } };
      }
      case "bulletList":
        onlyKeys(node, ["type", "attrs", "content"], "bulletList");
        attrsOf(node, [], "bulletList");
        return { type: "bulletList", content: this.items(node.content, "listItem", "bulletList", depth) };
      case "orderedList": {
        onlyKeys(node, ["type", "attrs", "content"], "orderedList");
        const attrs = attrsOf(node, ["start", "type"], "orderedList");
        const start = attrs.start ?? 1;
        if (!Number.isInteger(start) || (start as number) < 0 || (start as number) > 1_000_000) {
          fail("orderedList: start");
        }
        // A pasted list may carry its numbering style; it isn't kept.
        if (attrs.type !== undefined && attrs.type !== null && !/^[1aAiI]$/.test(String(attrs.type))) {
          fail("orderedList: type");
        }
        return {
          type: "orderedList",
          attrs: { start: start as number },
          content: this.items(node.content, "listItem", "orderedList", depth),
        };
      }
      case "taskList":
        onlyKeys(node, ["type", "attrs", "content"], "taskList");
        attrsOf(node, [], "taskList");
        return { type: "taskList", content: this.items(node.content, "taskItem", "taskList", depth) };
      case "codeBlock": {
        onlyKeys(node, ["type", "attrs", "content"], "codeBlock");
        const { language = null } = attrsOf(node, ["language"], "codeBlock");
        if (language !== null && !CODE_LANGUAGES.includes(language as CodeLanguage)) {
          fail("codeBlock: language");
        }
        const content = listOf(node.content, "codeBlock", false).map((text) => {
          const child = asNode(text, "codeBlock");
          if (child.type !== "text") fail("codeBlock: only text");
          return this.text(child, "codeBlock", false) as PlainText;
        });
        const attrs = { language: language as CodeLanguage | null };
        return content.length > 0 ? { type: "codeBlock", attrs, content } : { type: "codeBlock", attrs };
      }
      case "horizontalRule":
        onlyKeys(node, ["type", "attrs"], "horizontalRule");
        attrsOf(node, [], "horizontalRule");
        return { type: "horizontalRule" };
      case "table":
        return this.table(node, depth);
      case "image":
        return this.image(node);
      default:
        return fail(`${where}: unknown block ${String(node.type)}`);
    }
  }
}

/**
 * The stored form of a description, or null when it holds nothing. Throws ContentError for anything
 * outside schema version 2 or over the limits.
 */
export function parseRichText(input: unknown): RichText | null {
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(input) ?? "", "utf8");
  } catch {
    fail("not JSON");
  }
  if (size > MAX_CONTENT_BYTES) fail("too large");
  const doc = asNode(input, "document");
  if (doc.type !== "doc") fail("not a document");
  onlyKeys(doc, ["type", "content"], "document");
  const parsed: RichText = { type: "doc", content: new Parser().blocks(doc.content, "document", 0, false) };
  return isEmpty(parsed) ? null : parsed;
}

/** Reads stored content of any schema version this code knows (`README.md` 4). */
export function readRichText(schema: number | null, value: unknown): RichText | null {
  if (schema === null || value === null) return null;
  if ((READABLE_SCHEMAS as readonly number[]).includes(schema)) return value as RichText;
  throw new ContentError(`unknown schema ${schema}`);
}

function isEmpty(doc: RichText): boolean {
  return doc.content.every((block) => block.type === "paragraph" && !block.content);
}

/** The people a document mentions, for looking up their names. */
export function mentionedUserIds(doc: RichText | null): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      const node = value as Node;
      if (node.type === "mention") ids.add((node.attrs as { id: string }).id);
      visit(node.content);
    }
  };
  visit(doc?.content);
  return [...ids];
}
