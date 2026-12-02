import { Badge } from "./fields";

const STATUS_KINDS = {
  invited: "warning",
  active: "success",
  deactivated: "neutral",
  anonymized: "neutral",
} as const;

/** An account's status, with admin and locked marks, as words and badges. */
export function UserStatus({
  user,
}: {
  user: { status: keyof typeof STATUS_KINDS; isAdmin: boolean; isLocked: boolean };
}) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge kind={STATUS_KINDS[user.status]}>{user.status}</Badge>
      {user.isAdmin && <Badge kind="accent">admin</Badge>}
      {user.isLocked && <Badge kind="danger">locked</Badge>}
    </span>
  );
}

/** The same in words, for sorting. */
export function userStatusText(user: { status: string; isAdmin: boolean; isLocked: boolean }) {
  return [user.status, user.isAdmin && "admin", user.isLocked && "locked"].filter(Boolean).join(", ");
}
