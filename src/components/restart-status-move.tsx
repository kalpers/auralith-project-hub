"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { restartStatusMoveAction } from "@/app/projects/workflow-actions";

import { buttonClass } from "./fields";

/** Runs a failed or cancelled status move again (Phase 6 D14). */
export function RestartStatusMove({ projectId, version }: { projectId: string; version: number }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div>
      <button
        type="button"
        disabled={pending}
        className={buttonClass("secondary")}
        onClick={async () => {
          setPending(true);
          try {
            const result = await restartStatusMoveAction({ projectId, version });
            setMessage(result.ok ? null : result.message);
            if (result.ok) router.refresh();
          } finally {
            setPending(false);
          }
        }}
      >
        Move the items again
      </button>
      <div aria-live="polite">{message && <p role="alert" className="mt-2 text-sm text-danger">{message}</p>}</div>
    </div>
  );
}
