import { readFileSync } from "node:fs";
import path from "node:path";

import { LOAD_FOLDER } from "../../src/config/tooling-env";
import { maySeeProject, type DataSize } from "./load-plan";

/** What the builder made, for the driver (Phase 21 D5). Holds the run's one password. */
export type LoadItem = {
  id: string;
  key: string;
  project: number;
  /** Nobody in the run may view it ("sealed"), or only a group's members and its creator. */
  hidden: null | "sealed" | { members: number[] };
};

export type LoadProject = {
  id: string;
  key: string;
  sbu: number;
  template: "scrum" | "kanban";
  lead: number;
  statuses: { id: string; name: string; category: string }[];
  /** Its active sprint, and the planned one a sprint lead starts in the run. Scrum only. */
  sprintId: string | null;
  nextSprintId: string | null;
  /**
   * Cards on its board that nobody's hidden from the project's members, with their status when the
   * build ended, for writers to move: the active sprint's, or a Kanban project's first 200.
   */
  boardItems: { index: number; statusId: string }[];
};

export type LoadData = {
  builtAt: string;
  size: DataSize;
  password: string;
  keeperIndex: number;
  people: { id: string; email: string }[];
  sbus: { id: string; members: number[] }[];
  projects: LoadProject[];
  items: LoadItem[];
  attachments: { id: string; item: number }[];
  /** Each shared with one project, so whoever may browse it may open it. */
  dashboards: { id: string; owner: number; project: number }[];
  /** For writers' new items and field edits. */
  priorityIds: string[];
  taskTypeId: string;
  words: readonly string[];
};

/**
 * Whether a person in the run may view an item, from how the builder granted and restricted it:
 * those who may browse its project, less a restriction. Sealed items: nobody. Access lost in the
 * run is the driver's to apply (`removed`).
 */
export function viewRule(data: LoadData, removed: ReadonlySet<number> = new Set()) {
  return (person: number, item: LoadItem): boolean => {
    if (item.hidden === "sealed" || removed.has(person)) return false;
    if (!maySeeProject(person, item.project)) return false;
    return item.hidden === null || item.hidden.members.includes(person);
  };
}

export function loadPaths(name = "load") {
  const root = path.join(LOAD_FOLDER, name);
  return {
    root,
    files: path.join(root, "files"),
    backup: path.join(root, "backup"),
    data: path.join(root, "data.json"),
    results: path.join(LOAD_FOLDER, "results"),
  };
}

export function readLoadData(name = "load"): LoadData {
  return JSON.parse(readFileSync(loadPaths(name).data, "utf8")) as LoadData;
}
