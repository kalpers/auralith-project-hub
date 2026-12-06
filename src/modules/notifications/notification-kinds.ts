/** What a notice is about (11.2, Phase 13 D6). */
export const NOTIFICATION_KINDS = [
  "assigned",
  "mentioned",
  "commented",
  "changed",
  "due_soon",
  "sprint_started",
  "sprint_completed",
  "access_requested",
  "restriction_removed",
  // One notice per person for a whole bulk edit (Phase 14 C5).
  "bulk_changed",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Kinds about one item, rather than a sprint. */
export const ITEM_KINDS: readonly NotificationKind[] = [
  "assigned",
  "mentioned",
  "commented",
  "changed",
  "due_soon",
  "access_requested",
  "restriction_removed",
];
export const SPRINT_KINDS: readonly NotificationKind[] = ["sprint_started", "sprint_completed"];

/** Kinds a watcher hears of, which unwatching silences (D3). */
export const WATCHER_KINDS: readonly NotificationKind[] = ["commented", "changed"];

/** Email choices a person makes (11.3, D20). Status and other field changes are separate. */
export const EMAIL_CHOICES = [
  "assigned",
  "mentioned",
  "commented",
  "status",
  "fields",
  "due",
  "sprints",
  "accessRequests",
  "restrictionRemoved",
] as const;
export type EmailChoice = (typeof EMAIL_CHOICES)[number];

/** All on at first, except field changes, the noisiest (D20). */
export const DEFAULT_EMAIL: Record<EmailChoice, boolean> = {
  assigned: true,
  mentioned: true,
  commented: true,
  status: true,
  fields: false,
  due: true,
  sprints: true,
  accessRequests: true,
  restrictionRemoved: true,
};

export const EMAIL_CHOICE_LABELS: Record<EmailChoice, string> = {
  assigned: "Someone assigns an item to me",
  mentioned: "Someone mentions me",
  commented: "Someone comments on an item I watch",
  status: "The status of an item I watch changes",
  fields: "Other fields of an item I watch change",
  due: "An item I'm assigned or watch is due tomorrow",
  sprints: "A sprint with my items starts or completes",
  accessRequests: "Someone asks for access that I can give",
  restrictionRemoved: "An administrator removes the restriction from an item I reported",
};
