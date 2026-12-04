import { fileTypeFromBuffer } from "file-type";
import { imageSize } from "image-size";

import { PDF_KIND, previewOf, TEXT_KIND, UNKNOWN_KIND } from "./file-rules";

/** How much of a file is looked at. Enough for the size of nearly every image. */
export const HEAD_BYTES = 256 * 1024;
/** Text is recognized from this much (Phase 11 D9). */
const TEXT_BYTES = 8 * 1024;

const SAME: Record<string, string> = {
  "audio/ogg; codecs=opus": "audio/ogg",
  "audio/x-wav": "audio/wav",
  "audio/vnd.wave": "audio/wav",
};

/** Valid UTF-8 with no NUL or other control characters but tab, newlines and form feed. */
export function isText(head: Uint8Array, whole: boolean): boolean {
  const sample = head.subarray(0, TEXT_BYTES);
  const cutShort = !whole || head.length > TEXT_BYTES;
  // Cut short of a character that the end of the sample may have split.
  for (let cut = 0; cut <= (cutShort ? 3 : 0); cut += 1) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(sample.subarray(0, sample.length - cut));
      return !/[\u0000-\u0008\u000e-\u001a\u001c-\u001f]/.test(text);
    } catch {
      // Try again without the last byte.
    }
  }
  return false;
}

/**
 * What a file is, from its first bytes only (D9). Never from its name or what the browser says.
 * Anything that isn't known is left as unknown, so it only downloads.
 */
export async function detectKind(head: Uint8Array, whole: boolean): Promise<string> {
  let found: string | undefined;
  try {
    found = (await fileTypeFromBuffer(head))?.mime;
  } catch {
    // A file cut short or made to confuse. It is unknown.
    return UNKNOWN_KIND;
  }
  const kind = found && (SAME[found] ?? found);
  if (kind && (kind === PDF_KIND || (kind !== TEXT_KIND && previewOf(kind) !== "none"))) return kind;
  // HTML, SVG, scripts and other text are all the same: text.
  return head.length > 0 && isText(head, whole) ? TEXT_KIND : UNKNOWN_KIND;
}

/** The size an image shows at, if it can be told (D22). */
export function detectSize(head: Uint8Array, kind: string): { width: number; height: number } | undefined {
  if (previewOf(kind) !== "image") return undefined;
  try {
    const { width, height, orientation } = imageSize(head);
    const usable = (value: number) => Number.isInteger(value) && value > 0 && value <= 100_000;
    if (!usable(width) || !usable(height)) return undefined;
    // Cameras store some photos on their side.
    return (orientation ?? 1) >= 5 ? { width: height, height: width } : { width, height };
  } catch {
    return undefined;
  }
}
