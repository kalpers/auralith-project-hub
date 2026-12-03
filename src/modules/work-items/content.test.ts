import { getSchema } from "@tiptap/core";
import { Node as ProseNode } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";

import { editorExtensions } from "@/components/editor/extensions";

import {
  ContentError,
  MAX_CONTENT_BYTES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  mentionedUserIds,
  parseRichText,
  readRichText,
  safeHref,
} from "./content";

const person = "3f9a2c1e-1b2d-4c3e-9f4a-5b6c7d8e9f01";
const text = (value: string, marks?: unknown[]) => ({ type: "text", text: value, ...(marks && { marks }) });
const paragraph = (...content: unknown[]) => ({ type: "paragraph", ...(content.length && { content }) });
const doc = (...content: unknown[]) => ({ type: "doc", content });
const cell = (type: string, value: string) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [paragraph(text(value))],
});

/** One of everything schema version 1 allows (D12). */
const everything = doc(
  { type: "heading", attrs: { level: 2 }, content: [text("Steps")] },
  paragraph(
    text("bold", [{ type: "bold" }]),
    text(" italic", [{ type: "italic" }, { type: "underline" }]),
    text(" struck", [{ type: "strike" }]),
    text(" code", [{ type: "code" }]),
    { type: "hardBreak" },
    text("site", [{ type: "link", attrs: { href: "https://example.com/a?b=c" } }]),
    text(" "),
    { type: "mention", attrs: { id: person } },
  ),
  { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("one"))] }] },
  {
    type: "orderedList",
    attrs: { start: 3 },
    content: [
      {
        type: "listItem",
        content: [
          paragraph(text("three")),
          { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("nested"))] }] },
        ],
      },
    ],
  },
  {
    type: "taskList",
    content: [
      { type: "taskItem", attrs: { checked: true }, content: [paragraph(text("done"))] },
      { type: "taskItem", attrs: { checked: false }, content: [paragraph(text("not yet"))] },
    ],
  },
  { type: "codeBlock", attrs: { language: "typescript" }, content: [text("const a = 1;")] },
  { type: "codeBlock", attrs: { language: null } },
  { type: "horizontalRule" },
  {
    type: "table",
    content: [
      { type: "tableRow", content: [cell("tableHeader", "Name"), cell("tableHeader", "Value")] },
      { type: "tableRow", content: [cell("tableCell", "depth"), cell("tableCell", "12 m")] },
    ],
  },
  paragraph(),
);

const refused = (value: unknown) => {
  try {
    parseRichText(value);
  } catch (error) {
    if (error instanceof ContentError) return error.reason;
    throw error;
  }
  return "accepted";
};

describe("schema version 1 (D11, D12)", () => {
  it("keeps everything it allows, unchanged", () => {
    expect(parseRichText(everything)).toEqual(everything);
  });

  it("treats an empty document as no description", () => {
    expect(parseRichText(doc())).toBeNull();
    expect(parseRichText(doc(paragraph(), paragraph()))).toBeNull();
  });

  it("drops what the editor adds but the schema doesn't keep", () => {
    const parsed = parseRichText(
      doc(
        paragraph(
          text("x", [
            {
              type: "link",
              attrs: { href: "https://example.com", target: "_blank", rel: "opener", class: "x", title: null },
            },
          ]),
          { type: "mention", attrs: { id: person.toUpperCase(), label: "Mia", mentionSuggestionChar: "@" } },
        ),
        { type: "orderedList", attrs: { start: 1, type: "a" }, content: [{ type: "listItem", content: [paragraph(text("a"))] }] },
      ),
    );
    expect(parsed).toEqual(
      doc(
        paragraph(text("x", [{ type: "link", attrs: { href: "https://example.com" } }]), {
          type: "mention",
          attrs: { id: person },
        }),
        { type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [paragraph(text("a"))] }] },
      ),
    );
  });

  it("refuses nodes, marks and attributes outside the schema", () => {
    const cases: [string, unknown][] = [
      ["a script", doc({ type: "script", content: [text("alert(1)")] })],
      ["raw HTML", doc({ type: "html", attrs: { html: "<b>x</b>" } })],
      ["an image", doc({ type: "image", attrs: { src: "https://example.com/x.png" } })],
      ["a blockquote", doc({ type: "blockquote", content: [paragraph(text("x"))] })],
      ["a style attribute", doc({ type: "paragraph", attrs: { style: "color:red" } })],
      ["an onclick", doc(paragraph(text("x", [{ type: "bold", attrs: { onclick: "x()" } }])))],
      ["an unknown key", doc({ type: "paragraph", html: "<i>x</i>" })],
      ["an unknown mark", doc(paragraph(text("x", [{ type: "textStyle", attrs: { color: "red" } }])))],
      ["heading 5", doc({ type: "heading", attrs: { level: 5 } })],
      ["a made-up language", doc({ type: "codeBlock", attrs: { language: "brainfudge" } })],
      ["marks in code", doc({ type: "codeBlock", content: [text("x", [{ type: "bold" }])] })],
      ["a bad mention", doc(paragraph({ type: "mention", attrs: { id: "everyone" } }))],
      ["an empty text", doc(paragraph(text("")))],
      ["a NUL", doc(paragraph(text("a\u0000b")))],
      ["a repeated mark", doc(paragraph(text("x", [{ type: "bold" }, { type: "bold" }])))],
      ["a list without items", doc({ type: "bulletList", content: [] })],
      ["an item starting with a list", doc({ type: "bulletList", content: [{ type: "listItem", content: [{ type: "bulletList", content: [{ type: "listItem", content: [paragraph()] }] }] }] })],
      ["a merged cell", doc({ type: "table", content: [{ type: "tableRow", content: [{ ...cell("tableCell", "x"), attrs: { colspan: 2, rowspan: 1, colwidth: null } }] }] })],
      ["ragged rows", doc({ type: "table", content: [{ type: "tableRow", content: [cell("tableCell", "a"), cell("tableCell", "b")] }, { type: "tableRow", content: [cell("tableCell", "c")] }] })],
      ["not a document", { type: "paragraph" }],
      ["an array", [doc()]],
      ["a string", "<p>hello</p>"],
    ];
    for (const [name, value] of cases) expect(refused(value), name).not.toBe("accepted");
  });

  it("allows web and email links only", () => {
    for (const href of ["https://example.com", "http://intranet/kb/page", "mailto:team@example.com"]) {
      expect(safeHref(href), href).toBe(href);
    }
    for (const href of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>x</script>",
      "vbscript:x",
      "file:///etc/passwd",
      "/relative",
      "",
      `https://example.com/${"a".repeat(2000)}`,
    ]) {
      expect(safeHref(href), href).toBeNull();
      expect(refused(doc(paragraph(text("x", [{ type: "link", attrs: { href } }]))))).not.toBe("accepted");
    }
  });

  it("limits size, depth and tables", () => {
    expect(refused(doc(paragraph(text("x".repeat(MAX_CONTENT_BYTES)))))).toBe("too large");
    let deep: unknown = paragraph(text("bottom"));
    for (let level = 0; level < 30; level += 1) {
      deep = { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("x")), deep] }] };
    }
    expect(refused(doc(deep))).toBe("too deep");
    const row = (columns: number) => ({
      type: "tableRow",
      content: Array.from({ length: columns }, () => cell("tableCell", "x")),
    });
    expect(refused(doc({ type: "table", content: [row(MAX_TABLE_COLUMNS + 1)] }))).not.toBe("accepted");
    expect(
      refused(doc({ type: "table", content: Array.from({ length: MAX_TABLE_ROWS + 1 }, () => row(1)) })),
    ).toBe("too many table rows");
  });

  it("finds the people mentioned", () => {
    expect(mentionedUserIds(parseRichText(everything))).toEqual([person]);
    expect(mentionedUserIds(null)).toEqual([]);
  });

  it("reads stored version 1 and refuses versions it doesn't know", () => {
    expect(readRichText(null, null)).toBeNull();
    expect(readRichText(1, everything)).toBe(everything);
    expect(() => readRichText(2, everything)).toThrow(ContentError);
  });
});

describe("the editor and the server agree (D14)", () => {
  const schema = getSchema(editorExtensions());

  it("the editor accepts every stored document", () => {
    const stored = parseRichText(everything)!;
    const node = ProseNode.fromJSON(schema, stored);
    node.check();
  });

  it("what the editor produces parses back to the same document", () => {
    const fromEditor = ProseNode.fromJSON(schema, parseRichText(everything)).toJSON();
    expect(parseRichText(fromEditor)).toEqual(parseRichText(everything));
  });

  it("the editor has no node or mark the server would refuse", () => {
    expect(Object.keys(schema.nodes).sort()).toEqual(
      [
        "bulletList",
        "codeBlock",
        "doc",
        "hardBreak",
        "heading",
        "horizontalRule",
        "listItem",
        "mention",
        "orderedList",
        "paragraph",
        "table",
        "tableCell",
        "tableHeader",
        "tableRow",
        "taskItem",
        "taskList",
        "text",
      ].sort(),
    );
    expect(Object.keys(schema.marks).sort()).toEqual(
      ["bold", "code", "italic", "link", "strike", "underline"].sort(),
    );
  });
});
