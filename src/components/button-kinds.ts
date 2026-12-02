/**
 * Button looks (Phase 3, D10). Kept out of client components, whose exports are only references in
 * server components.
 */
export type ButtonKind = "primary" | "secondary" | "quiet" | "danger";

const BUTTON_BASE =
  "inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50";

const BUTTON_KINDS: Record<ButtonKind, string> = {
  primary: "bg-accent text-on-accent hover:bg-accent-hover",
  secondary: "border border-control bg-canvas text-fg hover:bg-hover",
  quiet: "text-fg hover:bg-hover",
  danger: "border border-danger bg-canvas text-danger hover:bg-danger-soft",
};

export function buttonClass(kind: ButtonKind = "secondary", extra = ""): string {
  return `${BUTTON_BASE} ${BUTTON_KINDS[kind]} ${extra}`.trim();
}

const DANGER =
  /^(Delete|Remove|Deactivate|Anonymize|Turn off|Make a password reset|Sign out everywhere)/;
const SECONDARY = /^(Dismiss|End session|Cancel|Unlock|Send me a test|Make new recovery codes)/;

/**
 * How a form's button looks, unless the screen says: actions that remove or end something look
 * dangerous, small chores look secondary, and the rest are the screen's main action.
 */
export function kindFor(submit: string): ButtonKind {
  if (DANGER.test(submit)) return "danger";
  if (SECONDARY.test(submit)) return "secondary";
  return "primary";
}
