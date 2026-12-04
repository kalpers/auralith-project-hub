import { mergeAttributes, Node } from "@tiptap/core";

import { attachmentIdFromUrl, attachmentUrl } from "@/modules/files/file-rules";
import { IMAGE_WIDTHS, type ImageWidth } from "@/modules/work-items/content";

const REMOVED = "This image was removed, or you can no longer see it.";

function widthOf(value: unknown): ImageWidth | null {
  const number = Number(value);
  return IMAGE_WIDTHS.includes(number as ImageWidth) ? (number as ImageWidth) : null;
}

/**
 * Schema version 2's image (Phase 11 D17): an attachment, shown from this site's authorized address
 * only. Pasted HTML keeps an image only when it points at an attachment here (copied between items);
 * the server decides on save whether it may be copied. Images elsewhere are never fetched.
 */
export const AttachmentImage = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      attachmentId: { default: null },
      alt: { default: null },
      width: { default: null },
    };
  },

  parseHTML() {
    return [
      {
        tag: "img[src]",
        getAttrs: (element) => {
          const id = element.getAttribute("data-attachment-id") ?? attachmentIdFromUrl(element.getAttribute("src") ?? "");
          if (!id) return false;
          return {
            attachmentId: id,
            alt: element.getAttribute("alt") || null,
            width: widthOf(element.getAttribute("data-width")),
          };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const id = String(node.attrs.attachmentId);
    return [
      "img",
      mergeAttributes(
        {
          src: attachmentUrl(id),
          alt: node.attrs.alt ?? "",
          "data-attachment-id": id,
          ...(node.attrs.width && { "data-width": String(node.attrs.width) }),
        },
        // Nothing else from elsewhere is kept.
        { class: HTMLAttributes.class },
      ),
    ];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("figure");
      dom.className = "rich-image";
      dom.contentEditable = "false";
      const draw = (current: typeof node) => {
        const image = document.createElement("img");
        image.src = attachmentUrl(String(current.attrs.attachmentId));
        image.alt = String(current.attrs.alt ?? "");
        image.draggable = false;
        if (current.attrs.width) dom.dataset.width = String(current.attrs.width);
        else delete dom.dataset.width;
        image.addEventListener("error", () => {
          const note = document.createElement("p");
          note.className = "rich-image-missing";
          note.textContent = REMOVED;
          dom.replaceChildren(note);
        });
        const children: HTMLElement[] = [image];
        if (!current.attrs.alt) {
          const hint = document.createElement("p");
          hint.className = "rich-image-hint";
          hint.textContent = "No alt text yet. Select the image to add it.";
          children.push(hint);
        }
        dom.replaceChildren(...children);
      };
      draw(node);
      return {
        dom,
        update: (updated) => {
          if (updated.type.name !== "image") return false;
          draw(updated);
          return true;
        },
        ignoreMutation: () => true,
      };
    };
  },
});
