"use client";

import { X } from "lucide-react";
import { useId, useState } from "react";

import { discardPendingAttachmentAction } from "@/app/items/attachment-actions";
import { sizeText } from "@/modules/files/file-rules";

import { sendFile, type UploadedAttachment } from "./upload-request";

/**
 * Files chosen on the create form (Phase 11 D18): uploaded at once, seen only by this person, and
 * attached when the item is created. Ones not used are removed after a day.
 */
export function PendingAttachments({ projectId, maxMegabytes }: { projectId: string; maxMegabytes: number }) {
  const inputId = useId();
  const [files, setFiles] = useState<UploadedAttachment[]>([]);
  const [progress, setProgress] = useState<string>();
  const [failures, setFailures] = useState<string[]>([]);

  async function send(chosen: File[]) {
    const failed: string[] = [];
    for (const file of chosen) {
      try {
        const attachment = await sendFile({
          place: { projectId },
          file,
          maxMegabytes,
          onProgress: (percent) => setProgress(`Sending ${file.name}, ${percent}%`),
        });
        setFiles((current) => [...current, attachment]);
      } catch (error) {
        failed.push(`${file.name}: ${error instanceof Error ? error.message : "Not sent."}`);
      }
    }
    setProgress(undefined);
    setFailures(failed);
  }

  return (
    <div className="w-full">
      <label htmlFor={inputId} className="mb-1 block text-sm font-medium">
        Attachments (optional)
      </label>
      {files.length > 0 && (
        <ul aria-label="Files to attach" className="mb-2 flex flex-wrap gap-1.5">
          {files.map((file) => (
            <li
              key={file.id}
              className="inline-flex items-center gap-1 rounded-full border border-line py-0.5 pr-1 pl-2.5 text-sm"
            >
              <span className="break-all">{file.name}</span>
              <span className="text-muted">({sizeText(file.size)})</span>
              <input type="hidden" name="attachmentId" value={file.id} />
              <button
                type="button"
                aria-label={`Don't attach ${file.name}`}
                title={`Don't attach ${file.name}`}
                onClick={() => {
                  setFiles((current) => current.filter((item) => item.id !== file.id));
                  void discardPendingAttachmentAction({ attachmentId: file.id });
                }}
                className="inline-flex size-6 items-center justify-center rounded-full hover:bg-hover"
              >
                <X aria-hidden size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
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
        className="block w-full text-sm file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-control file:bg-canvas file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-fg hover:file:bg-hover"
      />
      <p className="mt-1 text-sm text-muted">
        Up to {maxMegabytes} MB each. Only you see them until the item is created. Photos may hold the place
        they were taken.
      </p>
      <div aria-live="polite">
        {progress && <p role="status" className="text-sm">{progress}</p>}
        {failures.map((failure) => (
          <p key={failure} role="alert" className="text-sm text-danger">
            {failure}
          </p>
        ))}
      </div>
    </div>
  );
}
