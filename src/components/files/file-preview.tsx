"use client";

import { useEffect, useId, useRef, useState } from "react";

import { attachmentUrl, previewOf, sizeText } from "@/modules/files/file-rules";

import { buttonClass } from "../button-kinds";
import { PdfView } from "./pdf-view";

const TEXT_BYTES = 1024 * 1024;

export type PreviewFile = { id: string; name: string; kind: string; size: number };

/**
 * A preview over the page (10.3, Phase 11 D19), with Download. Nothing loads until it opens. Images,
 * video and audio play from the authorized address; PDF is drawn as pictures and text read as text,
 * so neither is ever opened as a page.
 */
export function PreviewDialog({ file, onClose }: { file: PreviewFile; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => {
    const element = ref.current;
    if (element && !element.open) element.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onClose={onClose}
      className="m-auto max-h-[90vh] w-[min(56rem,calc(100vw-2rem))] overflow-auto rounded-lg border border-line bg-raised p-4 text-fg shadow-lg backdrop:bg-black/40"
    >
      <div className="mb-3 flex flex-wrap items-start gap-2">
        <h2 id={headingId} className="min-w-0 grow text-lg font-semibold break-all">
          {file.name}
          <span className="ml-2 text-sm font-normal text-muted">{sizeText(file.size)}</span>
        </h2>
        <a href={attachmentUrl(file.id, true)} className={buttonClass("secondary")} download>
          Download
        </a>
        <button type="button" className={buttonClass("secondary")} onClick={() => ref.current?.close()}>
          Close
        </button>
      </div>
      <PreviewContent file={file} />
    </dialog>
  );
}

function PreviewContent({ file }: { file: PreviewFile }) {
  const url = attachmentUrl(file.id);
  switch (previewOf(file.kind)) {
    case "image":
      // eslint-disable-next-line @next/next/no-img-element -- authorized by the server each time
      return <img src={url} alt={file.name} className="mx-auto max-w-full" />;
    case "video":
      return <video src={url} controls preload="metadata" className="w-full" />;
    case "audio":
      return <audio src={url} controls preload="metadata" className="w-full" />;
    case "pdf":
      return <PdfView url={url} />;
    case "text":
      return <TextView url={url} size={file.size} />;
    case "none":
      return <p className="text-sm text-muted">This kind of file can&apos;t be previewed. Download it to open it.</p>;
  }
}

/** The beginning, always as plain text (D19). */
function TextView({ url, size }: { url: string; size: number }) {
  const [text, setText] = useState<string>();
  useEffect(() => {
    const leaving = new AbortController();
    const load = async () => {
      if (size === 0) return "";
      const response = await fetch(url, {
        headers: { Range: `bytes=0-${TEXT_BYTES - 1}` },
        signal: leaving.signal,
      });
      if (!response.ok) throw new Error("Not loaded");
      return new TextDecoder().decode(await response.arrayBuffer());
    };
    load().then(setText, () => {
      if (!leaving.signal.aborted) setText("The file can't be shown.");
    });
    return () => leaving.abort();
  }, [url, size]);
  return (
    <>
      {size > TEXT_BYTES && <p className="mb-2 text-sm text-muted">Only the first 1 MB is shown.</p>}
      <pre
        className="max-h-[70vh] overflow-auto rounded-md border border-line bg-canvas p-3 text-sm whitespace-pre-wrap break-words"
        tabIndex={0}
        aria-label="The file's text"
      >
        {text ?? "Loading..."}
      </pre>
    </>
  );
}
