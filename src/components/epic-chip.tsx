import { Zap } from "lucide-react";

import { describeProgress, percentOf, type Progress } from "@/modules/work-items/item-rules";

/** The epic an item belongs to, on cards and rows (Phase 9 D18, D19). Only epics the reader can view. */
export function EpicChip({ epic }: { epic: { key: string; summary: string } }) {
  return (
    <span
      title={`Epic ${epic.key}: ${epic.summary}`}
      className="inline-flex max-w-48 items-center gap-1 truncate rounded-full bg-accent-soft px-1.5 font-medium text-accent"
    >
      <Zap aria-hidden size={11} className="shrink-0" />
      <span className="sr-only">Epic </span>
      <span className="truncate">{epic.summary}</span>
    </span>
  );
}

/**
 * An epic's progress (6.2, Phase 9 D5): a bar of done items, with the counts in words beside it or
 * for screen readers only.
 */
export function ProgressBar({
  progress,
  unit,
  words = "beside",
}: {
  progress: Progress;
  unit: "points" | "hours";
  words?: "beside" | "hidden";
}) {
  const text = describeProgress(progress, unit);
  const percent = percentOf(progress.done, progress.items);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span
        role="img"
        aria-label={words === "hidden" ? text : undefined}
        aria-hidden={words === "hidden" ? undefined : true}
        title={text}
        className="relative inline-block h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-line"
      >
        <span className="absolute inset-y-0 left-0 bg-success" style={{ width: `${percent}%` }} />
      </span>
      {words === "beside" && <span className="text-xs text-muted">{text}</span>}
    </span>
  );
}
