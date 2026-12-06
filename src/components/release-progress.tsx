import { Badge } from "./fields";

type Progress = { todo: number; inProgress: number; done: number; total: number; percentDone: number };

/**
 * A version's progress (13.4, Phase 15 D16): a bar split by status category, with the counts in
 * words for people who can't see the bar. Counts are of items the reader can view.
 */
export function ReleaseProgress({ progress }: { progress: Progress }) {
  const { todo, inProgress, done, total, percentDone } = progress;
  const width = (count: number) => `${total === 0 ? 0 : (count / total) * 100}%`;
  return (
    <div className="min-w-40">
      <div aria-hidden className="flex h-2 overflow-hidden rounded-full bg-hover">
        <span className="bg-success" style={{ width: width(done) }} />
        <span className="bg-info" style={{ width: width(inProgress) }} />
      </div>
      <p className="mt-1 text-xs text-muted">
        {total === 0
          ? "No items"
          : `${percentDone}% done: ${done} done, ${inProgress} in progress, ${todo} to do`}
      </p>
    </div>
  );
}

const STATE_BADGES = { unreleased: "neutral", released: "success", archived: "info" } as const;

export function VersionStateBadge({ state, label }: { state: keyof typeof STATE_BADGES; label: string }) {
  return <Badge kind={STATE_BADGES[state]}>{label}</Badge>;
}
