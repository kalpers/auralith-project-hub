import type { ProjectColor } from "@/modules/permissions/project-permissions";

/** Written out in full, so Tailwind finds each class (Phase 4 D12). */
export const PROJECT_COLOR_CLASSES: Record<ProjectColor, string> = {
  teal: "bg-project-teal",
  green: "bg-project-green",
  olive: "bg-project-olive",
  ochre: "bg-project-ochre",
  rust: "bg-project-rust",
  rose: "bg-project-rose",
  plum: "bg-project-plum",
  slate: "bg-project-slate",
};

export const PROJECT_COLOR_NAMES: Record<ProjectColor, string> = {
  teal: "Teal",
  green: "Green",
  olive: "Olive",
  ochre: "Ochre",
  rust: "Rust",
  rose: "Rose",
  plum: "Plum",
  slate: "Slate",
};

/** A project's color square with the first two letters of its key. Decorative beside its name. */
export function ProjectAvatar({
  projectKey,
  color,
  size = 32,
}: {
  projectKey: string;
  color: ProjectColor;
  size?: number;
}) {
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
      className={`inline-flex shrink-0 items-center justify-center rounded-md font-bold text-on-project ${PROJECT_COLOR_CLASSES[color]}`}
    >
      {projectKey.slice(0, 2)}
    </span>
  );
}
