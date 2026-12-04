import type { ShownAttachment } from "@/modules/files/attachments";
import { isUnnamed } from "@/modules/files/file-rules";

/** Where a file goes: an item, or a project's create form, pending until the item exists (Phase 11 D18). */
export type UploadPlace = { itemId: string } | { projectId: string };

/** What the browser gets back: dates arrive as text. */
export type UploadedAttachment = Omit<ShownAttachment, "createdAt"> & { createdAt: string };

const FAILED = "The file couldn't be sent. Try again.";

/** Sends one file (Phase 11 D6). Rejects with a message to show. */
export function sendFile(options: {
  place: UploadPlace;
  file: File;
  maxMegabytes: number;
  onProgress: (percent: number) => void;
  signal?: AbortSignal;
}): Promise<UploadedAttachment> {
  const { place, file, maxMegabytes, onProgress, signal } = options;
  return new Promise((resolve, reject) => {
    if (file.size > maxMegabytes * 1024 * 1024) {
      reject(new Error(`It is larger than ${maxMegabytes} MB.`));
      return;
    }
    const query = new URLSearchParams({ name: file.name || "file" });
    if (isUnnamed(file.name) || !file.name) query.set("unnamed", "1");
    const path =
      "itemId" in place
        ? `/api/items/${place.itemId}/attachments`
        : `/api/projects/${place.projectId}/attachments`;
    // Unlike fetch, this says how much was sent.
    const request = new XMLHttpRequest();
    request.open("POST", `${path}?${query.toString()}`);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.upload.onprogress = ({ loaded, total }) =>
      onProgress(total > 0 ? Math.round((loaded / total) * 100) : 0);
    request.onload = () => {
      let answer: { attachment?: UploadedAttachment; error?: { code: string; message: string } } = {};
      try {
        answer = JSON.parse(request.responseText) as typeof answer;
      } catch {
        // Not from this app.
      }
      if (answer.attachment) resolve(answer.attachment);
      else if (answer.error?.code === "validation_failed") {
        reject(new Error("Use a name of up to 200 characters, without slashes."));
      } else reject(new Error(answer.error?.message ?? FAILED));
    };
    request.onerror = () => reject(new Error(FAILED));
    request.onabort = () => reject(new Error("Canceled."));
    signal?.addEventListener("abort", () => request.abort());
    request.send(file);
  });
}
