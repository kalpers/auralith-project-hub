import { z } from "zod";

// Rules for attachments (area 10, Phase 11), ported from the Knowledge Hub's file rules. They need
// no database.

export const MAX_FILE_NAME = 200;
export const MAX_ATTACHMENTS_PER_ITEM = 200;
export const MAX_UPLOADS_AT_ONCE = 5;
export const MIN_UPLOAD_MEGABYTES = 1;
export const MAX_UPLOAD_MEGABYTES = 500;
export const DEFAULT_UPLOAD_MEGABYTES = 100;
/** Create-form uploads never used are removed after this (D18). */
export const PENDING_HOURS = 24;
export const MEGABYTE = 1024 * 1024;

export const UNKNOWN_KIND = "application/octet-stream";
export const TEXT_KIND = "text/plain";
export const PDF_KIND = "application/pdf";

/** The only kinds ever sent as themselves (D19). Everything else only downloads. */
const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"] as const;
const VIDEOS = ["video/mp4", "video/webm"] as const;
const AUDIO = ["audio/mpeg", "audio/ogg", "audio/wav"] as const;

export type Preview = "image" | "video" | "audio" | "pdf" | "text" | "none";

/** How a kind is previewed (10.3, D19). */
export function previewOf(kind: string): Preview {
  const among = (kinds: readonly string[]) => kinds.includes(kind);
  if (among(IMAGES)) return "image";
  if (among(VIDEOS)) return "video";
  if (among(AUDIO)) return "audio";
  if (kind === PDF_KIND) return "pdf";
  return kind === TEXT_KIND ? "text" : "none";
}

/** PDF and text previews read the file as data; they never open it as a page. */
export const opensInBrowser = (kind: string) => ["image", "video", "audio"].includes(previewOf(kind));

/** Without paths or control characters. Characters that don't show or turn text around are removed (D13). */
export const fileNameInput = z
  .string()
  .transform((value) => value.normalize("NFC").replace(/\p{Cf}/gu, "").trim())
  .refine(
    (value) =>
      value !== "" &&
      value !== "." &&
      value !== ".." &&
      [...value].length <= MAX_FILE_NAME &&
      value.isWellFormed() &&
      !/[\\/\p{Cc}\p{Zl}\p{Zp}]/u.test(value),
  );

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
};

/** For pasted images, which browsers all call `image.png` (D13): `pasted-image-20261203-141502.png`. */
export function generatedName(kind: string, at: Date = new Date()): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const stamp =
    `${at.getUTCFullYear()}${two(at.getUTCMonth() + 1)}${two(at.getUTCDate())}` +
    `-${two(at.getUTCHours())}${two(at.getUTCMinutes())}${two(at.getUTCSeconds())}`;
  const ending = EXTENSIONS[kind];
  return `pasted-image-${stamp}${ending ? `.${ending}` : ""}`;
}

const PASTED_NAME = /^image\.(png|jpe?g|gif|webp|avif)$/i;

/** Whether a pasted file has only the name browsers give every pasted image. */
export const isUnnamed = (name: string) => PASTED_NAME.test(name);

/** A single part of a file. "unsatisfiable" is past its end. Undefined sends all of it. */
export function readRange(
  header: string | null,
  size: number,
): { start: number; end: number } | "unsatisfiable" | undefined {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header ?? "");
  // Anything else, such as several parts at once, may be ignored.
  if (!match || (match[1] === "" && match[2] === "")) return undefined;
  if (match[1] === "") {
    const length = Math.min(Number(match[2]), size);
    return length === 0 ? "unsatisfiable" : { start: size - length, end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (match[2] !== "" && Number(match[2]) < start) return undefined;
  return start >= size ? "unsatisfiable" : { start, end };
}

/** A filename that can't add another header or escape its quotes. */
export function dispositionName(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `filename="${plain}"; filename*=UTF-8''${encoded}`;
}

/**
 * Headers for any answer about a file (D20). A kind not on the list is never named, so a browser has
 * nothing to run, and the content policy would stop it if it tried.
 */
export function fileHeaders(
  file: { name: string; kind: string; objectId: string },
  download: boolean,
): Record<string, string> {
  const inline = opensInBrowser(file.kind);
  return {
    "Content-Type": inline ? file.kind : UNKNOWN_KIND,
    "Content-Disposition": `${inline && !download ? "inline" : "attachment"}; ${dispositionName(file.name)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
    // Kept by this browser only, and asked about each time, so losing access takes effect at once.
    "Cache-Control": "private, no-cache",
    ETag: `"${file.objectId}"`,
    "Accept-Ranges": "bytes",
  };
}

/** "1.4 MB", for lists. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
}

/** The address an attachment is opened at. Always this site, always authorized (D21). */
export function attachmentUrl(attachmentId: string, download = false): string {
  return `/api/attachments/${attachmentId}${download ? "?download" : ""}`;
}

const ATTACHMENT_URL = /^\/api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?#].*)?$/i;

/** The attachment an address of this site points at, as when an image is pasted from another item. */
export function attachmentIdFromUrl(value: string): string | undefined {
  let path = value;
  try {
    const url = new URL(value, "http://local.invalid");
    path = `${url.pathname}${url.search}`;
  } catch {
    return undefined;
  }
  return ATTACHMENT_URL.exec(path)?.[1]?.toLowerCase();
}
