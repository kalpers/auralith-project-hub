import type { ReactNode } from "react";

import {
  safeHref,
  type Block,
  type Cell,
  type Inline,
  type Mark,
  type RichText as Document,
} from "@/modules/work-items/content";

import { RichImage } from "./rich-image";

/**
 * Shows stored rich text as React elements (D13). There is no HTML string anywhere: React escapes
 * every text, and only the elements below can appear. Links are checked again when shown.
 */
export function RichText({
  doc,
  names,
  label,
  unknownName = "Former user",
}: {
  doc: Document;
  /** Current names of mentioned people, by ID; missing ones show as `unknownName`. */
  names: Record<string, string>;
  label?: string;
  unknownName?: string;
}) {
  const known = new Proxy(names, {
    get: (target, id: string) => (Object.hasOwn(target, id) ? target[id] : unknownName),
  });
  return (
    <div className="rich-text" role={label ? "group" : undefined} aria-label={label}>
      {doc.content.map((block, index) => (
        <BlockView key={index} block={block} names={known} />
      ))}
    </div>
  );
}

function withMarks(text: ReactNode, marks: Mark[] | undefined): ReactNode {
  return (marks ?? []).reduce<ReactNode>((inner, mark) => {
    switch (mark.type) {
      case "bold":
        return <strong>{inner}</strong>;
      case "italic":
        return <em>{inner}</em>;
      case "underline":
        return <u>{inner}</u>;
      case "strike":
        return <s>{inner}</s>;
      case "code":
        return <code>{inner}</code>;
      case "link": {
        const href = safeHref(mark.attrs.href);
        return href ? (
          <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc">
            {inner}
          </a>
        ) : (
          inner
        );
      }
    }
  }, text);
}

function Inlines({ content, names }: { content?: Inline[]; names: Record<string, string> }) {
  return (
    <>
      {(content ?? []).map((node, index) => {
        switch (node.type) {
          case "text":
            return <span key={index}>{withMarks(node.text, node.marks)}</span>;
          case "hardBreak":
            return <br key={index} />;
          case "mention":
            return (
              <span key={index} className="mention" data-type="mention">
                @{names[node.attrs.id]}
              </span>
            );
        }
      })}
    </>
  );
}

function Blocks({ blocks, names }: { blocks: Block[]; names: Record<string, string> }) {
  return (
    <>
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} names={names} />
      ))}
    </>
  );
}

function CellView({ cell, names }: { cell: Cell; names: Record<string, string> }) {
  const Tag = cell.type === "tableHeader" ? "th" : "td";
  return (
    <Tag>
      <Blocks blocks={cell.content} names={names} />
    </Tag>
  );
}

function BlockView({ block, names }: { block: Block; names: Record<string, string> }) {
  switch (block.type) {
    case "paragraph":
      return (
        <p>
          <Inlines content={block.content} names={names} />
        </p>
      );
    case "heading": {
      // Headings inside a description sit below the screen's own h1 and section h2s.
      const Tag = (["h3", "h4", "h5", "h6"] as const)[block.attrs.level - 1];
      return (
        <Tag>
          <Inlines content={block.content} names={names} />
        </Tag>
      );
    }
    case "bulletList":
      return (
        <ul>
          {block.content.map((item, index) => (
            <li key={index}>
              <Blocks blocks={item.content} names={names} />
            </li>
          ))}
        </ul>
      );
    case "orderedList":
      return (
        <ol start={block.attrs.start}>
          {block.content.map((item, index) => (
            <li key={index}>
              <Blocks blocks={item.content} names={names} />
            </li>
          ))}
        </ol>
      );
    case "taskList":
      return (
        <ul data-type="taskList">
          {block.content.map((item, index) => (
            <li key={index} data-checked={item.attrs.checked}>
              <label>
                <input type="checkbox" checked={item.attrs.checked} disabled readOnly />
                <span className="sr-only">{item.attrs.checked ? "Done" : "Not done"}</span>
              </label>
              <div>
                <Blocks blocks={item.content} names={names} />
              </div>
            </li>
          ))}
        </ul>
      );
    case "codeBlock":
      return (
        <pre tabIndex={0} aria-label={block.attrs.language ? `Code, ${block.attrs.language}` : "Code"}>
          <code>{(block.content ?? []).map((text) => text.text).join("")}</code>
        </pre>
      );
    case "horizontalRule":
      return <hr />;
    case "image":
      return <RichImage attrs={block.attrs} />;
    case "table":
      return (
        <table>
          <tbody>
            {block.content.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.content.map((cell, cellIndex) => (
                  <CellView key={cellIndex} cell={cell} names={names} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
  }
}
