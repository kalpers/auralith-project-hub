import {
  Bookmark,
  Bug,
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  ChevronUp,
  Equal,
  Lightbulb,
  ListTree,
  SquareCheck,
  TriangleAlert,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";

import type { ItemIcon } from "@/modules/work-items/item-rules";

/** Our own icon and theme color for each item type icon (D1). */
const TYPE_ICONS: Record<ItemIcon, { Icon: LucideIcon; color: string }> = {
  epic: { Icon: Zap, color: "text-accent" },
  story: { Icon: Bookmark, color: "text-success" },
  task: { Icon: SquareCheck, color: "text-info" },
  bug: { Icon: Bug, color: "text-danger" },
  subtask: { Icon: ListTree, color: "text-info" },
  idea: { Icon: Lightbulb, color: "text-warning" },
  risk: { Icon: TriangleAlert, color: "text-warning" },
  chore: { Icon: Wrench, color: "text-muted" },
};

export const ICON_LABELS: Record<ItemIcon, string> = {
  epic: "Lightning",
  story: "Bookmark",
  task: "Check box",
  bug: "Bug",
  subtask: "Branches",
  idea: "Light bulb",
  risk: "Warning sign",
  chore: "Wrench",
};

/** An item type's icon, with its name for screen readers unless it is shown beside it. */
export function TypeIcon({
  icon,
  name,
  size = 16,
  decorative = false,
}: {
  icon: ItemIcon;
  name: string;
  size?: number;
  decorative?: boolean;
}) {
  const { Icon, color } = TYPE_ICONS[icon];
  return (
    <span className={`inline-flex shrink-0 ${color}`} title={decorative ? undefined : name}>
      <Icon aria-hidden size={size} />
      {!decorative && <span className="sr-only">{name}</span>}
    </span>
  );
}

const PRIORITY_ICONS: { Icon: LucideIcon; color: string }[] = [
  { Icon: ChevronsUp, color: "text-danger" },
  { Icon: ChevronUp, color: "text-warning" },
  { Icon: Equal, color: "text-muted" },
  { Icon: ChevronDown, color: "text-info" },
  { Icon: ChevronsDown, color: "text-info" },
];

/** A priority by its rank, highest first, always with its name beside it. */
export function PriorityLabel({ rank, name }: { rank: number; name: string }) {
  const { Icon, color } = PRIORITY_ICONS[Math.min(Math.max(rank, 1), 5) - 1];
  return (
    <span className="inline-flex items-center gap-1">
      <Icon aria-hidden size={16} className={color} />
      {name}
    </span>
  );
}
