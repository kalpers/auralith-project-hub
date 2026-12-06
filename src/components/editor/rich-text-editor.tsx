"use client";

import type { Editor, JSONContent } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import {
  Bold,
  Code,
  Image as ImageIcon,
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
import { previewOf } from "@/modules/files/file-rules";
import {
  IMAGE_WIDTHS,
  MAX_ALT_TEXT,
  safeHref,
  type ImageWidth,
  type RichText,
} from "@/modules/work-items/content";

import { inputClass } from "../fields";
import { sendFile, type UploadedAttachment, type UploadPlace } from "../files/upload-request";
import { editorExtensions } from "./extensions";

/** Where pasted, dropped and chosen images go (Phase 11 D16, D18). Without it, images can't be added. */
export type ImageUploads = {
  place: UploadPlace;
  maxMegabytes: number;
  /** Told about each upload, as the create form keeps them. */
  onUploaded?: (attachment: UploadedAttachment) => void;
};

/** Images only; a browser's name for the kind is a hint here, and the server decides (D9). */
const isImageFile = (file: File) => /^image\/(png|jpeg|gif|webp|avif)$/.test(file.type);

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
  uploads,
  findPeople,
}: {
  initial: RichText | null;
  names: Record<string, string>;
  projectId: string;
  label: string;
  onChange: (doc: JSONContent) => void;
  uploads?: ImageUploads;
  /** Who `@` finds; by default people who can browse the project. Comments offer the item's (Phase 12 D6). */
  findPeople?: (query: string) => Promise<Person[]>;
}) {
  const [mention, setMention] = useState<MentionState | null>(null);
  const mentionRef = useRef<MentionState | null>(null);
  const onChangeRef = useRef(onChange);
  // The editor is made once, and one editor always searches the same place.
  const [peopleSearch] = useState(() => findPeople);
  const [imageStatus, setImageStatus] = useState<{ kind: "status" | "alert"; text: string } | null>(null);
  const addImagesRef = useRef<(files: File[], at?: number) => boolean>(() => false);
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
        if (peopleSearch) return peopleSearch(query);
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
      // Pasted or dropped image files are uploaded, then placed where they were put (D16).
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        return files.length > 0 && addImagesRef.current(files);
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (moved || files.length === 0) return false;
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        if (!addImagesRef.current(files, at)) return false;
        event.preventDefault();
        return true;
      },
    },
    // Plain JSON: an image's attributes changed in the editor aren't plain objects, and server
    // actions would send them as references the server can't read (Phase 11).
    onUpdate: ({ editor: current }) => onChangeRef.current(JSON.parse(JSON.stringify(current.getJSON()))),
  });

  /** Says whether it took the files. Progress shows only to this person (D16). */
  const addImages = (files: File[], at?: number): boolean => {
    if (!editor) return false;
    if (!uploads) {
      setImageStatus({ kind: "alert", text: "You can't add images here." });
      return true;
    }
    const images = files.filter(isImageFile);
    if (images.length === 0) {
      setImageStatus({ kind: "alert", text: "Only images go in the text. Attach other files to the item." });
      return true;
    }
    void (async () => {
      let place = at;
      const failures: string[] = [];
      for (const file of images) {
        try {
          const attachment = await sendFile({
            place: uploads.place,
            file,
            maxMegabytes: uploads.maxMegabytes,
            onProgress: (percent) => setImageStatus({ kind: "status", text: `Sending image, ${percent}%` }),
          });
          uploads.onUploaded?.(attachment);
          if (editor.isDestroyed) return;
          if (previewOf(attachment.kind) !== "image") {
            failures.push(`${file.name || "Image"}: it isn't an image this app shows, so it was attached instead.`);
            continue;
          }
          const node = { type: "image", attrs: { attachmentId: attachment.id, alt: null, width: null } };
          const target = place ?? editor.state.selection.to;
          editor.chain().focus().insertContentAt(Math.min(target, editor.state.doc.content.size), node).run();
          place = undefined;
        } catch (error) {
          failures.push(`${file.name || "Image"}: ${error instanceof Error ? error.message : "Not sent."}`);
        }
      }
      setImageStatus(
        failures.length > 0
          ? { kind: "alert", text: failures.join(" ") }
          : { kind: "status", text: images.length === 1 ? "Image added." : `${images.length} images added.` },
      );
    })();
    return true;
  };
  useEffect(() => {
    addImagesRef.current = addImages;
  });

  return (
    <div className="rounded-md border border-control bg-canvas">
      {editor && <Toolbar editor={editor} onImages={uploads ? (files) => addImages(files) : undefined} />}
      {editor && <ImageControls editor={editor} />}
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
      <div aria-live="polite" className="px-3">
        {imageStatus && (
          <p role={imageStatus.kind} className={`py-1 text-sm ${imageStatus.kind === "alert" ? "text-danger" : "text-muted"}`}>
            {imageStatus.text}
          </p>
        )}
      </div>
    </div>
  );
}

/** Alt text and width for the selected image (Phase 11 D17). The editor asks for alt text, never requires it. */
function ImageControls({ editor }: { editor: Editor }) {
  const image = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current.isActive("image")
        ? {
            alt: String(current.getAttributes("image").alt ?? ""),
            width: (current.getAttributes("image").width ?? null) as ImageWidth | null,
          }
        : null,
  });
  const altId = useId();
  const widthId = useId();
  if (!image) return null;
  const set = (attrs: Record<string, unknown>) => editor.chain().updateAttributes("image", attrs).run();
  return (
    <div className="flex flex-wrap items-end gap-3 border-b border-line px-2 py-2" role="group" aria-label="Image">
      <label htmlFor={altId} className="text-sm font-medium">
        Alt text
        <input
          id={altId}
          value={image.alt}
          maxLength={MAX_ALT_TEXT}
          placeholder="What the image shows"
          onChange={(event) => set({ alt: event.target.value || null })}
          className={`mt-1 w-72 max-w-full text-base font-normal ${inputClass}`}
        />
      </label>
      <label htmlFor={widthId} className="text-sm font-medium">
        Width
        <select
          id={widthId}
          value={image.width ?? ""}
          onChange={(event) => set({ width: event.target.value ? Number(event.target.value) : null })}
          className={`mt-1 text-base font-normal ${inputClass}`}
        >
          <option value="">Full width or its own size</option>
          {IMAGE_WIDTHS.filter((width) => width !== 100).map((width) => (
            <option key={width} value={width}>
              {width}%
            </option>
          ))}
        </select>
      </label>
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

function Toolbar({ editor, onImages }: { editor: Editor; onImages?: (files: File[]) => void }) {
  const imageInput = useRef<HTMLInputElement>(null);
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
        {onImages && (
          <>
            <ToolButton label="Image" Icon={ImageIcon} onClick={() => imageInput.current?.click()} />
            <input
              ref={imageInput}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
              multiple
              hidden
              aria-label="Choose images"
              onChange={(event) => {
                const chosen = [...(event.target.files ?? [])];
                event.target.value = "";
                if (chosen.length > 0) onImages(chosen);
              }}
            />
          </>
        )}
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
