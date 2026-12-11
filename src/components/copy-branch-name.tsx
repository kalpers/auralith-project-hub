"use client";

import { useState } from "react";

import { buttonClass } from "./button-kinds";

/** A branch name to copy, so new work names its item (Phase 23 D16). */
export function CopyBranchName({ name }: { name: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <code className="max-w-full rounded border border-line bg-sidebar px-2 py-1 break-all">{name}</code>
      <button
        type="button"
        className={buttonClass("secondary")}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(name);
            setState("copied");
          } catch {
            setState("failed");
          }
        }}
      >
        Copy branch name
      </button>
      <span aria-live="polite" className="text-muted">
        {state === "copied" ? "Copied." : state === "failed" ? "Couldn't copy. Select the name and copy it yourself." : ""}
      </span>
    </div>
  );
}
