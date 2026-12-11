import { RETENTION } from "@/infrastructure/retention";
import { SESSION_MAX_DAYS } from "@/modules/auth/sessions";
import { PENDING_HOURS } from "@/modules/files/file-rules";
import { KEPT_DAYS as NOTICE_DAYS } from "@/modules/notifications/notification-rules";
import { IMPORT_RESULT_DAYS, IMPORT_UPLOAD_HOURS } from "@/modules/import-export/import-rules";
import { TRASH_DAYS } from "@/modules/projects/lifecycle-rules";

export type RetentionRow = { what: string; kept: string };

const days = (count: number) => `${count} ${count === 1 ? "day" : "days"}`;
const hours = (count: number) => `${count} ${count === 1 ? "hour" : "hours"}`;

/**
 * What is kept and for how long, for the "Data kept" section of the settings screen (Phase 20 D22).
 * Every number comes from the constant the clean-up itself uses.
 */
export function retentionRows(): RetentionRow[] {
  return [
    { what: "Audit log, item history and work logs", kept: "Always. Nothing removes them." },
    { what: "Items in the trash", kept: `${days(TRASH_DAYS)}, then deleted for good with everything about them` },
    { what: "Notifications", kept: days(NOTICE_DAYS) },
    { what: "Sign-in sessions", kept: `${days(SESSION_MAX_DAYS)} at most, and records of ended ones ${days(RETENTION.endedSessionDays)}` },
    { what: "Delivered email and notices waiting to send", kept: days(RETENTION.deliveredEventDays) },
    { what: "Finished background jobs", kept: days(RETENTION.finishedJobDays) },
    { what: "Retry keys that make a repeated request safe", kept: hours(RETENTION.idempotencyHours) },
    { what: "Attachments nobody finished adding", kept: hours(PENDING_HOURS) },
    { what: "CSV files being imported", kept: `${hours(IMPORT_UPLOAD_HOURS)} if never started, and ${days(IMPORT_RESULT_DAYS)} after the import finishes` },
    { what: "GitHub webhook deliveries", kept: days(RETENTION.codeHostDeliveryDays) },
    { what: "Backups", kept: "As long as you keep the copies. Data removed here stays in older backups." },
  ];
}
