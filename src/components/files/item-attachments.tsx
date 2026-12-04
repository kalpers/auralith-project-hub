"use client";

import { FileText, Paperclip, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, type DragEvent } from "react";

import { removeAttachmentAction } from "@/app/items/attachment-actions";
import { sizeText } from "@/modules/files/file-rules";

import { buttonClass } from "../button-kinds";
import { DateText } from "../dates";
import { PreviewDialog, type PreviewFile } from "./file-preview";
import { sendFile } from "./upload-request";

export type AttachmentRow = PreviewFile & {
  uploadedBy: { id: string; name: string };
  createdAt: Date;
  mayRemove: boolean;
};

/**
 * An item's attachments (10.1, Phase 11 D12 to D16): open, preview and download for everyone who can
 * view it; add by choosing or dropping files with "attach files"; remove one's own, or any with
 * "delete items". Progress shows only here; others see a file once it has arrived (live update).
 */
export function ItemAttachments({
  itemId,
  attachments,
  mayAttach,
  maxMegabytes,
  usedInText,
}: {
  itemId: string;
  attachments: AttachmentRow[];
  mayAttach: boolean;
  maxMegabytes: number;
  /** Attachments the description or a long text field shows, to warn before removing (D23). */
  usedInText: string[];
}) {
  const router = useRouter();
  const inputId = useId();
  const [progress, setProgress] = useState<string>();
  const [notes, setNotes] = useState<{ kind: "status" | "alert"; text: string }[]>([]);
  const [previewing, setPreviewing] = useState<PreviewFile>();
  const [confirming, setConfirming] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const used = new Set(usedInText);

  async function send(chosen: File[]) {
    const results: { kind: "status" | "alert"; text: string }[] = [];
    let added = 0;
    for (const file of chosen) {
      try {
        await sendFile({
          place: { itemId },
          file,
          maxMegabytes,
          onProgress: (percent) => setProgress(`Sending ${file.name}, ${percent}%`),
        });
        added += 1;
      } catch (error) {
        results.push({ kind: "alert", text: `${file.name}: ${error instanceof Error ? error.message : "Not sent."}` });
      }
    }
    if (added > 0) results.unshift({ kind: "status", text: added === 1 ? "1 file attached." : `${added} files attached.` });
    setProgress(undefined);
    setNotes(results);
    router.refresh();
  }

  async function remove(attachment: AttachmentRow) {
    const result = await removeAttachmentAction({ attachmentId: attachment.id });
    setConfirming(undefined);
    setNotes([
      result.ok
        ? { kind: "status", text: `${attachment.name} was removed.` }
        : { kind: "alert", text: result.message },
    ]);
    router.refresh();
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (!mayAttach || progress !== undefined) return;
    const files = [...event.dataTransfer.files];
    if (files.length > 0) void send(files);
  };

  return (
    <section aria-labelledby={`${itemId}-attachments`} className="mt-8">
      <h2 id={`${itemId}-attachments`} className="mb-2 flex items-center gap-2 text-lg font-semibold">
        <Paperclip aria-hidden size={18} />
        Attachments
        <span className="text-sm font-normal text-muted">({attachments.length})</span>
      </h2>
      {attachments.length === 0 ? (
        <p className="text-sm text-muted">No attachments.</p>
      ) : (
        <ul aria-label="Attachments" className="divide-y divide-line rounded-lg border border-line">
          {attachments.map((attachment) => (
            <li key={attachment.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <FileText aria-hidden size={16} className="shrink-0 text-muted" />
              <button
                type="button"
                className="min-w-0 cursor-pointer text-left break-all text-link underline-offset-2 hover:underline"
                onClick={() => setPreviewing(attachment)}
                aria-label={`Open ${attachment.name}`}
              >
                {attachment.name}
              </button>
              <span className="text-muted">{sizeText(attachment.size)}</span>
              <span className="min-w-0 grow text-muted">
                {attachment.uploadedBy.name}, <DateText value={attachment.createdAt} />
              </span>
              <a
                href={`/api/attachments/${attachment.id}?download`}
                download
                className="text-link underline-offset-2 hover:underline"
                aria-label={`Download ${attachment.name}`}
              >
                Download
              </a>
              {attachment.mayRemove &&
                (confirming === attachment.id ? (
                  <span className="flex w-full flex-wrap items-center gap-2 pt-1">
                    <span role="alert">
                      Remove {attachment.name}?
                      {used.has(attachment.id) && " It is shown in this item's text, which will say the image was removed."}
                    </span>
                    <button type="button" className={buttonClass("danger")} onClick={() => void remove(attachment)}>
                      Remove
                    </button>
                    <button type="button" className={buttonClass("secondary")} onClick={() => setConfirming(undefined)}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className={buttonClass("quiet", "min-h-8 px-2")}
                    aria-label={`Remove ${attachment.name}`}
                    title="Remove"
                    onClick={() => setConfirming(attachment.id)}
                  >
                    <Trash2 aria-hidden size={16} />
                  </button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {mayAttach && (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`mt-3 rounded-lg border border-dashed p-4 ${dragging ? "border-accent bg-accent-soft" : "border-control bg-sidebar"}`}
        >
          <label htmlFor={inputId} className="block text-sm font-medium">
            Attach files
          </label>
          <input
            id={inputId}
            type="file"
            multiple
            disabled={progress !== undefined}
            onChange={(event) => {
              const chosen = [...(event.target.files ?? [])];
              event.target.value = "";
              if (chosen.length > 0) void send(chosen);
            }}
            className="mt-2 block w-full text-sm file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-control file:bg-canvas file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-fg hover:file:bg-hover"
          />
          <p className="mt-2 text-sm text-muted">
            Or drop files here. Up to {maxMegabytes} MB each. Anyone with access to this item can open them.
            Photos may hold the place they were taken.
          </p>
        </div>
      )}
      <div aria-live="polite">
        {progress && <p role="status" className="mt-2 text-sm">{progress}</p>}
        {notes.map((note) => (
          <p
            key={note.text}
            role={note.kind}
            className={`mt-2 text-sm ${note.kind === "alert" ? "text-danger" : ""}`}
          >
            {note.text}
          </p>
        ))}
      </div>
      {previewing && <PreviewDialog file={previewing} onClose={() => setPreviewing(undefined)} />}
    </section>
  );
}
