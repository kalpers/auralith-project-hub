/**
 * Kinds of account notice. From Phase 13 the item access kinds are notifications (D14) and are no
 * longer made; rows made before stay until dismissed.
 */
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
