import type { AnyExtension } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Mention, { type MentionOptions } from "@tiptap/extension-mention";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";

import { safeHref } from "@/modules/work-items/content";

import { AttachmentImage } from "./image-node";

/**
 * The description editor's nodes and marks: exactly schema version 2 (D12, Phase 11 D17). Anything
 * pasted that isn't here is dropped by the editor, and the server checks again (D14).
 */
export function editorExtensions(
  mention: Partial<MentionOptions["suggestion"]> = {},
): AnyExtension[] {
  return [
    StarterKit.configure({
      blockquote: false,
      heading: { levels: [1, 2, 3, 4] },
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: "https",
        isAllowedUri: (url) => safeHref(url) !== null,
        HTMLAttributes: { rel: "noopener noreferrer nofollow ugc", target: "_blank" },
      },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    AttachmentImage,
    Mention.configure({
      HTMLAttributes: { class: "mention" },
      renderText: ({ node }) => `@${node.attrs.label ?? "someone"}`,
      renderHTML: ({ node, options }) => [
        "span",
        { ...options.HTMLAttributes, "data-type": "mention", "data-id": node.attrs.id },
        `@${node.attrs.label ?? "someone"}`,
      ],
      suggestion: mention,
    }),
  ];
}
