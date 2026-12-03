/** Kinds of account notice. Item access kinds move to notifications in Phase 13 (Phase 5 C5). */
export const NOTICE_KINDS = [
  "reset_link_created",
  "two_step_removed",
  "email_changed",
  "password_reset",
  "admin_self_granted",
  "item_restriction_removed",
  "item_access_requested",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
