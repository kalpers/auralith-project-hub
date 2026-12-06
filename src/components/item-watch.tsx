import { Eye } from "lucide-react";

import { setWatchAction } from "@/app/notifications/actions";

import { ActionForm } from "./action-form";

/**
 * Watching an item (11.1, Phase 13 D1, D4): the reader's own choice, and who watches among those
 * who can view it. Watchers hear of comments, status and field changes.
 */
export function ItemWatch({
  itemId,
  watch,
}: {
  itemId: string;
  watch: { watching: boolean; watchers: { id: string; name: string }[]; more: number };
}) {
  const total = watch.watchers.length + watch.more;
  return (
    <section aria-label="Watching" className="mb-4 rounded-lg border border-line px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <p className="flex items-center gap-2 text-sm">
          <Eye aria-hidden size={16} className="text-muted" />
          {watch.watching ? "You're watching this item." : "You're not watching this item."}
        </p>
        <ActionForm key={String(watch.watching)} action={setWatchAction} submit={watch.watching ? "Stop watching" : "Watch"} kind="secondary">
          <input type="hidden" name="itemId" value={itemId} />
          <input type="hidden" name="watching" value={String(!watch.watching)} />
        </ActionForm>
      </div>
      {total > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">
            {total === 1 ? "1 person watching" : `${total} people watching`}
          </summary>
          <ul className="mt-1 mb-1 list-disc pl-5">
            {watch.watchers.map((person) => (
              <li key={person.id}>{person.name}</li>
            ))}
            {watch.more > 0 && <li className="text-muted">and {watch.more} more</li>}
          </ul>
        </details>
      ) : (
        <p className="text-sm text-muted">Nobody is watching it.</p>
      )}
    </section>
  );
}
