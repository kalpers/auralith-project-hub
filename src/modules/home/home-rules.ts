import { z } from "zod";

// Home and profile rules (Phase 17), pure so they are unit tested.

/** Rows in each Home section (D1 to D4). */
export const HOME_ROWS = 10;
/** Recent work on a profile (D12). */
export const PROFILE_WORK_ROWS = 10;
/** Projects on Home (D6). */
export const HOME_PROJECTS = 8;
/** Views remembered per person, the oldest removed (D5). */
export const MAX_RECENT_VIEWS = 50;
/** A repeat view within this many seconds doesn't write again. */
export const VIEW_REFRESH_SECONDS = 60;

export const MAX_TITLE_LENGTH = 100;
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
/** The only kinds a profile photo may be (D14). Never SVG. */
export const PHOTO_KINDS = ["image/png", "image/jpeg", "image/webp"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export const isPhotoKind = (kind: string | null | undefined): kind is PhotoKind =>
  (PHOTO_KINDS as readonly string[]).includes(kind ?? "");

/** Plain text, 1 to 100 characters, cleaned (D13). Empty means no title. */
export const titleInput = z
  .string()
  .transform((value) => value.normalize("NFC").replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim())
  .refine((value) => [...value].length <= MAX_TITLE_LENGTH)
  .transform((value) => (value === "" ? null : value));

/** The address of a person's photo. The version makes a changed photo load again. */
export const photoPath = (userId: string, changedAt: Date) =>
  `/api/people/${userId}/photo?v=${changedAt.getTime()}`;

/**
 * Which of a person's SBUs the viewer sees (D11): all of them on the viewer's own profile, else
 * only those whose members the viewer may see.
 */
export function visibleSbus<T extends { id: string }>(
  sbus: T[],
  options: { isMe: boolean; mayViewMembers: (sbuId: string) => boolean },
): T[] {
  return options.isMe ? sbus : sbus.filter((sbu) => options.mayViewMembers(sbu.id));
}

type ProjectChoice = { id: string; name: string };

/**
 * "My projects" (D6): the most recently viewed projects first, then the rest by name, at most
 * HOME_PROJECTS. `recentIds` is newest first; ones the viewer can't browse aren't in `browsable`.
 */
export function orderMyProjects<T extends ProjectChoice>(browsable: T[], recentIds: string[]): T[] {
  const byId = new Map(browsable.map((project) => [project.id, project]));
  const recent: T[] = [];
  for (const id of recentIds) {
    const project = byId.get(id);
    if (project && !recent.includes(project)) recent.push(project);
  }
  const rest = browsable
    .filter((project) => !recent.includes(project))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id));
  return [...recent, ...rest].slice(0, HOME_PROJECTS);
}
