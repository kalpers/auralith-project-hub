"use client";

import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";

import { buttonClass } from "../button-kinds";

const MAX_PIXELS = 4096 * 4096;

async function open(url: string): Promise<PDFDocumentLoadingTask> {
  // Loaded only when a preview opens (Phase 11 D19).
  const pdf = await import("pdfjs-dist");
  pdf.GlobalWorkerOptions.workerPort ??= new Worker(
    new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url),
    { type: "module" },
  );
  // Only the display part is used, which never runs a PDF's scripts, and draws to a canvas.
  return pdf.getDocument({
    url,
    enableXfa: false,
    // Needs files of its own, which aren't served.
    useWasm: false,
    disableAutoFetch: true,
    maxImageSize: MAX_PIXELS,
    verbosity: 0,
  });
}

/** One page of a PDF at a time, as a picture. Ported from the Knowledge Hub. */
export function PdfView({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  const [number, setNumber] = useState(1);

  useEffect(() => {
    let left = false;
    let task: PDFDocumentLoadingTask | undefined;
    const load = async () => {
      task = await open(url);
      if (left) {
        // Closed before it began. What it was loading no longer matters.
        task.promise.catch(() => {});
        await task.destroy();
        return;
      }
      const loaded = await task.promise;
      if (!left) setPdf(loaded);
    };
    load().catch(() => {
      if (!left) setFailed(true);
    });
    return () => {
      left = true;
      void task?.destroy().catch(() => {});
    };
  }, [url]);

  useEffect(() => {
    if (!pdf) return;
    let cancel = () => {};
    let left = false;
    const draw = async () => {
      const page = await pdf.getPage(number);
      const target = canvas.current;
      if (left || !target) return;
      const natural = page.getViewport({ scale: 1 });
      const room = Math.max(target.parentElement?.clientWidth ?? 800, 200);
      const wanted = (room / natural.width) * Math.min(window.devicePixelRatio || 1, 2);
      const scale = Math.min(wanted, Math.sqrt(MAX_PIXELS / (natural.width * natural.height)));
      const viewport = page.getViewport({ scale });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      const drawing = page.render({ canvas: target, viewport });
      cancel = () => drawing.cancel();
      await drawing.promise;
      target.dataset.page = String(number);
    };
    draw().catch(() => {
      if (!left) setFailed(true);
    });
    return () => {
      left = true;
      cancel();
    };
  }, [pdf, number]);

  if (failed) return <p role="alert">This PDF can&apos;t be shown. Download it instead.</p>;
  return (
    <div>
      {pdf ? (
        <p className="mb-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonClass("secondary")}
            disabled={number <= 1}
            onClick={() => setNumber(number - 1)}
          >
            Previous page
          </button>
          <span role="status">{`Page ${number} of ${pdf.numPages}`}</span>
          <button
            type="button"
            className={buttonClass("secondary")}
            disabled={number >= pdf.numPages}
            onClick={() => setNumber(number + 1)}
          >
            Next page
          </button>
        </p>
      ) : (
        <p>Loading...</p>
      )}
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Page ${number}, as a picture. Download the file to read its text.`}
        className="w-full border border-line bg-canvas"
      />
    </div>
  );
}
