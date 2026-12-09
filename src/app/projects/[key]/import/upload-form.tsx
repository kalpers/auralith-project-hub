"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button, Notice } from "@/components/fields";

const MESSAGES: Record<string, string> = {
  validation_failed:
    "This file couldn't be read as CSV. It needs a header row, at least one item, UTF-8 text and no more than 100 columns.",
  too_large: "This file is too large.",
  not_possible: "Another import into this project is still running. Wait for it to finish.",
  forbidden: "You can't import items into this project.",
  not_found: "You can't import items into this project.",
  archived: "This project is archived, so items can't be imported into it.",
};

/**
 * Sends the chosen file to the server (Phase 19 C6) and opens the new import. It uses `fetch`, as the
 * attachment uploads do, because a plain form post carries no origin under this site's referrer policy.
 */
export function UploadForm({ projectKey }: { projectKey: string }) {
  const router = useRouter();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(form: FormData) {
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch("/api/import", { method: "POST", body: form });
      const body = (await response.json()) as { runId?: string; error?: { code: string; message: string } };
      if (response.ok && body.runId) {
        router.push(`/projects/${projectKey}/import/${body.runId}`);
        return;
      }
      setProblem(MESSAGES[body.error?.code ?? ""] ?? body.error?.message ?? "The file couldn't be uploaded.");
    } catch {
      setProblem("The file couldn't be uploaded. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send(new FormData(event.currentTarget));
      }}
      className="flex flex-col items-start gap-3"
    >
      <input type="hidden" name="project" value={projectKey} />
      <label className="block text-sm font-medium">
        CSV file
        <input
          type="file"
          name="file"
          accept=".csv,text/csv"
          required
          className="mt-1 block w-full max-w-md rounded-md border border-control bg-canvas px-3 py-2 text-base font-normal"
        />
      </label>
      <Button type="submit" disabled={busy}>
        Upload and continue
      </Button>
      <div aria-live="polite">{problem && <Notice kind="danger">{problem}</Notice>}</div>
    </form>
  );
}
