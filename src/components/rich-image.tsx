"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { attachmentUrl } from "@/modules/files/file-rules";
import type { ImageAttrs } from "@/modules/work-items/content";

type Sizes = Record<string, { width: number | null; height: number | null }>;

/** Null where no item's attachments are known, so images are only loaded to find out. */
const ImageSizes = createContext<Sizes | null>(null);

/**
 * The item's current attachments and their sizes, so images take their room before they load
 * (Phase 11 D22), and a removed one is known without asking (D23).
 */
export function ImageSizesProvider({ sizes, children }: { sizes: Sizes; children: ReactNode }) {
  return <ImageSizes.Provider value={sizes}>{children}</ImageSizes.Provider>;
}

/**
 * An image in stored rich text (D17, D23): loaded as it scrolls into view, from the authorized
 * address. A removed attachment, or one the reader can't see, shows a note instead.
 */
export function RichImage({ attrs }: { attrs: ImageAttrs }) {
  const sizes = useContext(ImageSizes);
  const size = sizes?.[attrs.attachmentId];
  const image = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  // An image just pasted isn't in the item's list until the page reads it again, so only one that
  // was in the list and left it counts as removed without loading. Others are loaded to find out.
  const [listed, setListed] = useState(Boolean(size));
  if (size && !listed) setListed(true);
  useEffect(() => {
    // It may have failed before the page was ready to hear about it.
    const element = image.current;
    if (element?.complete && element.naturalWidth === 0) setFailed(true);
  }, []);
  const missing = failed || (listed && sizes !== null && !size);
  return (
    <figure className="rich-image" data-width={attrs.width ?? undefined}>
      {missing ? (
        <p className="rich-image-missing">This image was removed, or you can no longer see it.</p>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- authorized by the server each time
        <img
          ref={image}
          src={attachmentUrl(attrs.attachmentId)}
          alt={attrs.alt ?? ""}
          loading="lazy"
          width={size?.width ?? undefined}
          height={size?.height ?? undefined}
          onError={() => setFailed(true)}
        />
      )}
    </figure>
  );
}
