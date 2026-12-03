"use client";

import type { Editor, JSONContent } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import {
  Bold,
  Code,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  SquareCode,
  Strikethrough,
  Table as TableIcon,
  Underline,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { findProjectPeopleAction } from "@/app/items/actions";
import { safeHref, type RichText } from "@/modules/work-items/content";

import { inputClass } from "../fields";
import { editorExtensions } from "./extensions";

type Person = { id: string; name: string };
type MentionState = {
  items: Person[];
  index: number;
  command: (person: { id: string; label: string }) => void;
};

/** Stored mentions hold an ID only; the editor shows the person's current name (D13). */
function withMentionLabels(node: JSONContent, names: Record<string, string>): JSONContent {
  if (node.type === "mention" && node.attrs?.id) {
    return { ...node, attrs: { ...node.attrs, label: names[node.attrs.id] ?? "Former user" } };
  }
  return node.content
    ? { ...node, content: node.content.map((child) => withMentionLabels(child, names)) }
    : node;
}

/** True when the editor holds no text, mention, rule or table: saved as no description. */
export function isEmptyDoc(doc: JSONContent): boolean {
  return (
    !doc.content ||
    doc.content.every((block) => block.type === "paragraph" && !(block.content?.length ?? 0))
  );
}

/**
 * The description editor (D12, D14): only the nodes and marks of schema version 1. Pasted content is
 * reduced to them here, and the server checks again. `@` finds people who can browse the project.
 */
export function RichTextEditor({
  initial,
  names,
  projectId,
  label,
  onChange,
}: {
  initial: RichText | null;
  names: Record<string, string>;
  projectId: string;
  label: string;
  onChange: (doc: JSONContent) => void;
}) {
  const [mention, setMention] = useState<MentionState | null>(null);
  const mentionRef = useRef<MentionState | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    mentionRef.current = mention;
    onChangeRef.current = onChange;
  });
  const listId = useId();

  const editor = useEditor({
    immediatelyRender: false,
    extensions: editorExtensions({
      char: "@",
      items: async ({ query }) => {
        if ([...query.trim()].length < 2) return [];
        const result = await findProjectPeopleAction({ projectId, query });
        return result.ok ? result.value : [];
      },
      render: () => {
        const show = (props: SuggestionProps<Person, { id: string; label: string }>) =>
          setMention({ items: props.items, index: 0, command: props.command });
        return {
          onStart: show,
          onUpdate: show,
          onExit: () => setMention(null),
          onKeyDown: ({ event }: SuggestionKeyDownProps) => {
            const current = mentionRef.current;
            if (!current || current.items.length === 0) return false;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              const step = event.key === "ArrowDown" ? 1 : -1;
              const count = current.items.length;
              setMention({ ...current, index: (current.index + step + count) % count });
              return true;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              const person = current.items[current.index];
              current.command({ id: person.id, label: person.name });
              return true;
            }
            if (event.key === "Escape") {
              setMention(null);
              return true;
            }
            return false;
          },
        };
      },
    }),
    content: initial ? withMentionLabels(initial as JSONContent, names) : "",
    editorProps: {
      attributes: {
        class: "rich-text",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
      },
    },
    onUpdate: ({ editor: current }) => onChangeRef.current(current.getJSON()),
  });

  return (
    <div className="rounded-md border border-control bg-canvas">
      {editor && <Toolbar editor={editor} />}
      <div className="relative">
        <EditorContent editor={editor} />
        {mention && mention.items.length > 0 && (
          <ul
            id={listId}
            role="listbox"
            aria-label="People to mention"
            className="absolute left-3 z-20 mt-1 w-64 rounded-md border border-line bg-raised py-1 shadow-md"
          >
            {mention.items.map((person, index) => (
              <li
                key={person.id}
                role="option"
                aria-selected={index === mention.index}
                className={`cursor-pointer px-3 py-1.5 text-sm ${
                  index === mention.index ? "bg-accent-soft text-accent" : "hover:bg-hover"
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  mention.command({ id: person.id, label: person.name });
                }}
              >
                {person.name}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ToolButton({
  label,
  Icon,
  active = false,
  onClick,
}: {
  label: string;
  Icon: LucideIcon;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      // Keeps the text's focus and selection while formatting with the mouse.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex size-8 items-center justify-center rounded ${
        active ? "bg-accent-soft text-accent" : "text-fg hover:bg-hover"
      }`}
    >
      <Icon aria-hidden size={16} />
    </button>
  );
}

const BLOCKS = [
  { value: "p", label: "Text" },
  { value: "1", label: "Heading 1" },
  { value: "2", label: "Heading 2" },
  { value: "3", label: "Heading 3" },
  { value: "4", label: "Heading 4" },
] as const;

function Toolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      underline: current.isActive("underline"),
      strike: current.isActive("strike"),
      code: current.isActive("code"),
      link: current.isActive("link"),
      bulletList: current.isActive("bulletList"),
      orderedList: current.isActive("orderedList"),
      taskList: current.isActive("taskList"),
      codeBlock: current.isActive("codeBlock"),
      heading: ([1, 2, 3, 4] as const).find((level) => current.isActive("heading", { level })),
    }),
  });
  const [linking, setLinking] = useState(false);
  const [href, setHref] = useState("");
  const [linkError, setLinkError] = useState(false);
  const chain = () => editor.chain().focus();

  const applyLink = () => {
    if (!href.trim()) {
      chain().extendMarkRange("link").unsetLink().run();
      setLinking(false);
      return;
    }
    const safe = safeHref(href.includes(":") ? href.trim() : `https://${href.trim()}`);
    if (!safe) {
      setLinkError(true);
      return;
    }
    chain().extendMarkRange("link").setLink({ href: safe }).run();
    setLinking(false);
  };

  return (
    <div className="border-b border-line px-1 py-1">
      <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5">
        <label className="sr-only" htmlFor={`${editor.instanceId}-block`}>
          Text style
        </label>
        <select
          id={`${editor.instanceId}-block`}
          className="mr-1 h-8 rounded border border-control bg-canvas px-1 text-sm"
          value={state.heading ? String(state.heading) : "p"}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "p") chain().setParagraph().run();
            else chain().setHeading({ level: Number(value) as 1 | 2 | 3 | 4 }).run();
          }}
        >
          {BLOCKS.map((block) => (
            <option key={block.value} value={block.value}>
              {block.label}
            </option>
          ))}
        </select>
        <ToolButton label="Bold" Icon={Bold} active={state.bold} onClick={() => chain().toggleBold().run()} />
        <ToolButton label="Italic" Icon={Italic} active={state.italic} onClick={() => chain().toggleItalic().run()} />
        <ToolButton label="Underline" Icon={Underline} active={state.underline} onClick={() => chain().toggleUnderline().run()} />
        <ToolButton label="Strikethrough" Icon={Strikethrough} active={state.strike} onClick={() => chain().toggleStrike().run()} />
        <ToolButton label="Inline code" Icon={Code} active={state.code} onClick={() => chain().toggleCode().run()} />
        <ToolButton
          label="Link"
          Icon={LinkIcon}
          active={state.link}
          onClick={() => {
            setHref(editor.getAttributes("link").href ?? "");
            setLinkError(false);
            setLinking((open) => !open);
          }}
        />
        <ToolButton label="Bulleted list" Icon={List} active={state.bulletList} onClick={() => chain().toggleBulletList().run()} />
        <ToolButton label="Numbered list" Icon={ListOrdered} active={state.orderedList} onClick={() => chain().toggleOrderedList().run()} />
        <ToolButton label="Task list" Icon={ListChecks} active={state.taskList} onClick={() => chain().toggleTaskList().run()} />
        <ToolButton label="Code block" Icon={SquareCode} active={state.codeBlock} onClick={() => chain().toggleCodeBlock().run()} />
        <ToolButton
          label="Table"
          Icon={TableIcon}
          onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
        />
        <ToolButton label="Divider" Icon={Minus} onClick={() => chain().setHorizontalRule().run()} />
      </div>
      {linking && (
        <div className="flex flex-wrap items-end gap-2 px-1 py-2">
          <label className="text-sm font-medium">
            Link address
            <input
              type="url"
              value={href}
              onChange={(event) => {
                setHref(event.target.value);
                setLinkError(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  applyLink();
                }
              }}
              aria-invalid={linkError}
              className={`mt-1 w-72 max-w-full text-base font-normal ${inputClass}`}
            />
          </label>
          <button type="button" onClick={applyLink} className="min-h-9 rounded-md border border-control px-3 text-sm hover:bg-hover">
            Apply link
          </button>
          {linkError && (
            <p role="alert" className="w-full text-sm text-danger">
              Use an http, https or mailto address.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
