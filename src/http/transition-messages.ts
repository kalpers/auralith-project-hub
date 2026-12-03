import { PERMISSION_LABELS } from "@/components/project-labels";
import { REQUIRABLE_FIELD_LABELS } from "@/modules/workflows/workflow-rules";
import type { TransitionRefusedError } from "@/workflows/transition-item";

/** What a refused move says, on the item screen and the board alike (Phase 6 D11, Phase 7 D10). */
export function refusalMessage(error: TransitionRefusedError): string {
  const { refusal } = error;
  switch (refusal.reason) {
    case "stale":
      return "Someone else changed this item's status, so it wasn't moved. Its current status is shown now.";
    case "no-transition":
      return "The workflow doesn't allow this move from the item's current status.";
    case "permission":
      return `Only people who can "${PERMISSION_LABELS[refusal.permission]}" may make this move.`;
    case "fields":
      return `Fill in ${refusal.fields.map((field) => REQUIRABLE_FIELD_LABELS[field].toLowerCase()).join(", ")} first.`;
  }
}
