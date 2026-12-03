import { CATEGORY_LABELS, type StatusCategory } from "@/modules/workflows/workflow-rules";

/** Category colors from the theme tokens (Phase 6 D19). The name is always shown, so color is never the only signal. */
export const CATEGORY_STYLES: Record<StatusCategory, string> = {
  todo: "border-line bg-hover text-fg",
  in_progress: "border-info bg-info-soft text-info",
  done: "border-success bg-success-soft text-success",
};

/** A status, colored by its category (3.1). */
export function StatusLozenge({
  name,
  category,
  showCategory = false,
}: {
  name: string;
  category: StatusCategory;
  /** Also say the category in words, for places where it matters, such as the editor. */
  showCategory?: boolean;
}) {
  return (
    <span
      className={`inline-flex max-w-full items-center rounded border px-1.5 py-0.5 text-xs font-semibold break-words ${CATEGORY_STYLES[category]}`}
    >
      {name}
      {showCategory ? (
        <span className="ml-1 font-normal">({CATEGORY_LABELS[category]})</span>
      ) : (
        <span className="sr-only"> ({CATEGORY_LABELS[category]})</span>
      )}
    </span>
  );
}
