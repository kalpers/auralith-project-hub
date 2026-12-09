import type { ReactNode } from "react";

import type { RichText as Document } from "@/modules/work-items/content";
import type { FieldType } from "@/modules/fields/field-rules";
import type { HistoryField } from "@/modules/work-items/item-rules";

import { DateText, formatDay } from "./dates";
import { LocalTime } from "./local-time";
import { Empty, List } from "./fields";
import { RichText } from "./rich-text";

type Value = string | string[] | boolean | Document | null;

export type HistoryEntry = {
  id: string;
  field: HistoryField;
  from: Value;
  to: Value;
  occurredAt: Date;
  actorName: string;
  /** A custom field row's field, by its current name (Phase 10 D10). */
  customField?: { name: string; type: FieldType } | null;
};

const FIELD_NAMES: Record<
  Exclude<
    HistoryField,
    "created" | "restriction" | "status-moved" | "link" | "custom-field" | "attachment" | "moved" | "trashed"
  >,
  string
> = {
  summary: "summary",
  description: "description",
  type: "type",
  priority: "priority",
  assignee: "assignee",
  labels: "labels",
  startDate: "start date",
  dueDate: "due date",
  status: "status",
  resolution: "resolution",
  estimate: "estimate",
  sprint: "sprint",
  parent: "epic",
  "time-remaining": "remaining time",
  "original-estimate": "original estimate",
  components: "components",
  fixVersions: "fix versions",
  affectsVersions: "affects versions",
};

function shown(field: HistoryField, value: Value): ReactNode {
  if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
    // No sprint is the backlog (Phase 8 D2). An empty remaining time reads as estimate less time
    // spent (Phase 12 D17).
    const empty = field === "sprint" ? "the backlog" : field === "time-remaining" ? "not set" : "none";
    return <span className="text-muted">{empty}</span>;
  }
  if ((field === "dueDate" || field === "startDate") && typeof value === "string") return formatDay(value);
  // An epic, by key (Phase 9 D12).
  if (field === "parent") return String(value);
  // Durations such as "1h 30m" (Phase 12 D11).
  if (field === "time-remaining" || field === "original-estimate") return String(value);
  if (Array.isArray(value)) return value.join(", ");
  return <q className="break-words">{String(value)}</q>;
}

/** A custom field's value in history (Phase 10 D10), by the field's type. */
function shownCustom(type: FieldType | undefined, value: Value): ReactNode {
  if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
    return <span className="text-muted">none</span>;
  }
  if (type === "date" && typeof value === "string") return formatDay(value);
  if (type === "date-time" && typeof value === "string") return <LocalTime value={value} />;
  if (Array.isArray(value)) return value.join(", ");
  return <q className="break-words">{String(value)}</q>;
}

/** What happened, in words. Restriction changes never say who is in it (D20). */
function describe(entry: HistoryEntry): ReactNode {
  switch (entry.field) {
    case "custom-field": {
      const name = entry.customField?.name ?? "a field";
      const type = entry.customField?.type;
      if (type === "long-text") return <>changed {name}</>;
      return (
        <>
          changed {name} from {shownCustom(type, entry.from)} to {shownCustom(type, entry.to)}
        </>
      );
    }
    case "created":
      return "created the item";
    case "restriction":
      if (entry.from && entry.to) return "changed who can see the item";
      return entry.to ? "restricted the item" : "removed the restriction";
    case "description":
      return "changed the description";
    case "attachment":
      // By name, "(removed)" once removed (Phase 11 D15).
      return entry.to ? (
        <>
          attached <q className="break-all">{String(entry.to)}</q>
        </>
      ) : (
        <>
          removed the attachment <q className="break-all">{String(entry.from)}</q>
        </>
      );
    case "link":
      // "blocks WEB-3", from this item's side (Phase 9 D12).
      return entry.to ? <>added the link {String(entry.to)}</> : <>removed the link {String(entry.from)}</>;
    case "sprint":
      return (
        <>
          moved the item from {shown(entry.field, entry.from)} to {shown(entry.field, entry.to)}
        </>
      );
    case "moved":
      // By key, from and to (Phase 18 D13).
      return (
        <>
          moved the item from {String(entry.from)} to {String(entry.to)}
        </>
      );
    case "trashed":
      return entry.to ? <>moved the item to the trash</> : <>restored the item from the trash</>;
    case "status-moved":
      // Made by the status move after a published workflow change (Phase 6 C1).
      return (
        <>
          moved the item from {shown(entry.field, entry.from)} to {shown(entry.field, entry.to)} by
          changing the workflow
        </>
      );
    default:
      return (
        <>
          changed the {FIELD_NAMES[entry.field]} from {shown(entry.field, entry.from)} to{" "}
          {shown(entry.field, entry.to)}
        </>
      );
  }
}

/** One history change, in words, with when and any earlier text. */
export function HistoryRow({ entry }: { entry: HistoryEntry }) {
  return (
    <>
      <p>
        <span className="font-medium">{entry.actorName}</span> {describe(entry)}
      </p>
      <p className="text-xs text-muted">
        <DateText value={entry.occurredAt} time />
      </p>
      {(entry.field === "description" || entry.customField?.type === "long-text") &&
        entry.from &&
        typeof entry.from === "object" &&
        !Array.isArray(entry.from) && (
          <details className="mt-1">
            <summary className="cursor-pointer text-link">
              Earlier {entry.field === "description" ? "description" : entry.customField?.name}
            </summary>
            <div className="mt-1 rounded-md border border-line px-3 py-1">
              <RichText
                doc={entry.from}
                names={{}}
                unknownName="someone"
                label={`Earlier ${entry.field === "description" ? "description" : entry.customField?.name}`}
              />
            </div>
          </details>
        )}
    </>
  );
}

/** An item's history, newest first, for anyone who can view the item (9.3, D20). */
export function ItemHistory({ entries }: { entries: HistoryEntry[] }) {
  if (entries.length === 0) return <Empty>No history yet.</Empty>;
  return (
    <List label="History">
      {entries.map((entry) => (
        <li key={entry.id} className="px-3 py-2 text-sm">
          <HistoryRow entry={entry} />
        </li>
      ))}
    </List>
  );
}
