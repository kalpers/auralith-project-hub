"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { MAX_PHOTO_BYTES, PHOTO_KINDS } from "@/modules/home/home-rules";

const FAILED = "The photo couldn't be sent. Try again.";

/** Chooses and sends the person's own profile photo (Phase 17 D14). The server checks the bytes. */
export function PhotoUpload({ hasPhoto }: { hasPhoto: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ kind: "idle" | "busy" | "done" | "failed"; message?: string }>({ kind: "idle" });

  async function send(file: File) {
    if (file.size > MAX_PHOTO_BYTES) {
      setState({ kind: "failed", message: "It is larger than 2 MB." });
      return;
    }
    setState({ kind: "busy" });
    try {
      const response = await fetch("/api/account/photo", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      if (response.ok) {
        setState({ kind: "done", message: "Photo saved." });
        router.refresh();
        return;
      }
      const answer = (await response.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
      setState({
        kind: "failed",
        message:
          answer?.error?.code === "validation_failed"
            ? "Use a PNG, JPEG or WebP image."
            : (answer?.error?.message ?? FAILED),
      });
    } catch {
      setState({ kind: "failed", message: FAILED });
    }
  }

  return (
    <div>
      <label htmlFor="photo-file" className="mb-1 block text-sm font-medium">
        {hasPhoto ? "Replace photo" : "Add a photo"}
      </label>
      <input
        ref={input}
        id="photo-file"
        type="file"
        accept={PHOTO_KINDS.join(",")}
        disabled={state.kind === "busy"}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void send(file);
          event.target.value = "";
        }}
        className="block w-full text-sm file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-line file:bg-raised file:px-3 file:py-1.5 file:text-sm"
      />
      <p className="mt-1 text-xs text-muted">PNG, JPEG or WebP, up to 2 MB. Photos may hold the place they were taken.</p>
      <div aria-live="polite" className="mt-2 text-sm">
        {state.kind === "busy" && <p>Sending</p>}
        {state.kind === "done" && <p className="text-success">{state.message}</p>}
        {state.kind === "failed" && <p className="text-danger">{state.message}</p>}
      </div>
    </div>
  );
}
