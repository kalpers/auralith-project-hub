import { PRODUCT_NAME } from "@/config/product";

import type { NotificationKind } from "./notification-kinds";
import { fieldName, listNames, oneLine } from "./notification-rules";

export type Described = {
  kind: NotificationKind;
  actor: string | null;
  requester: string | null;
  key: string | null;
  summary: string | null;
  projectName: string;
  sprintName: string | null;
  commentId: string | null;
  fields: string[];
  customNames: Record<string, string>;
  /** For a bulk edit: how many of its changed items the reader can view (Phase 14 C5). */
  bulkCount?: number | null;
};

/** The item as a notice names it: its key, and its summary when the reader can view it (C4). */
function itemName(notice: Described): string {
  const key = notice.key ?? "an item";
  return notice.summary === null ? key : `${key} ${oneLine(notice.summary)}`;
}

/** What happened, in one line. Used in the list and as an email's subject. */
export function notificationText(notice: Described): string {
  const actor = oneLine(notice.actor ?? "Someone");
  const item = itemName(notice);
  switch (notice.kind) {
    case "assigned":
      return `${actor} assigned ${item} to you`;
    case "mentioned":
      return notice.commentId
        ? `${actor} mentioned you in a comment on ${item}`
        : `${actor} mentioned you on ${item}`;
    case "commented":
      return `${actor} commented on ${item}`;
    case "changed": {
      const names = notice.fields.map((field) => fieldName(field, notice.customNames));
      return names.length === 0 ? `${actor} changed ${item}` : `${actor} changed ${listNames(names)} on ${item}`;
    }
    case "due_soon":
      return `${item} is due tomorrow`;
    case "sprint_started":
      return `${actor} started ${oneLine(notice.sprintName ?? "a sprint")} in ${oneLine(notice.projectName)}`;
    case "sprint_completed":
      return `${actor} completed ${oneLine(notice.sprintName ?? "a sprint")} in ${oneLine(notice.projectName)}`;
    case "access_requested":
      return `${oneLine(notice.requester ?? actor)} asked for access to ${item} in ${oneLine(notice.projectName)}`;
    case "restriction_removed":
      return `${actor} removed the restriction from ${item}, which you reported, so everyone who can browse its project can see it`;
    case "bulk_changed": {
      const count = notice.bulkCount ?? 0;
      const items = count === 1 ? "1 item" : `${count} items`;
      return notice.fields.includes("assigned")
        ? `${actor} changed ${items} in a bulk edit, assigning some to you`
        : `${actor} changed ${items} in a bulk edit, including items you watch`;
    }
  }
}

/** Plain text with links. Never descriptions, comment text or field values (D21). */
export function notificationEmail(
  notice: Described,
  links: { open: string; choices: string },
): { subject: string; text: string } {
  const what = notificationText(notice);
  return {
    subject: what,
    text: [`${what}.`, links.open, `Choose which emails ${PRODUCT_NAME} sends you:\n${links.choices}`, ""].join("\n\n"),
  };
}
