/**
 * The shape of the load test's data and people (Phase 21 D5 to D7). Pure, so it can be unit tested
 * and so the data builder and the driver agree on it. Ported from the Knowledge Hub's load plan
 * (its Phase 18), with work items, projects and sprints in place of pages and spaces.
 */

/** A small seeded generator, so every data build and run makes the same choices. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(random: () => number, list: readonly T[]): T => list[Math.floor(random() * list.length)];

/**
 * In the summary, description and comments of every "sealed" item, which nobody in the run may
 * view. A response to anyone in the run that holds it is a leak (D9).
 */
export const SEALED_MARKER = "quillfeather";

/**
 * Group-restricted items carry `rg<index>z` in their summary, so a response can be checked against
 * who may view that one item (D9). It is always a word of its own: without the word boundaries, a
 * random nonce or file hash holding such letters counted as a leak in a Phase 21 run.
 */
export const restrictedToken = (index: number) => `rg${index}z`;
export const RESTRICTED_TOKEN = /\brg(\d+)z\b/g;

/** In many summaries, so search has a word that matches a lot. */
export const COMMON_WORD = "harbour";

const SYLLABLES = ["ka", "lo", "mir", "sen", "ta", "vor", "ul", "ne", "pra", "dis", "ro", "fen", "qua", "bel", "tor", "ish"];

/** 400 made-up words. Search picks from them, so some are rare and some common. */
export const VOCABULARY: readonly string[] = (() => {
  const random = seeded(21);
  const words = new Set<string>();
  while (words.size < 400) {
    const length = 2 + Math.floor(random() * 2);
    words.add(Array.from({ length }, () => pick(random, SYLLABLES)).join(""));
  }
  return [...words];
})();

/** Words weighted so the first ones are frequent and the last ones rare, as in real text. */
export function sentence(random: () => number, words: number): string {
  const chosen = Array.from({ length: words }, () => VOCABULARY[Math.floor(random() ** 2.5 * VOCABULARY.length)]);
  const text = chosen.join(" ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

/** Spreads `total` over `parts` as evenly as whole numbers allow. */
export function spread(total: number, parts: number): number[] {
  return Array.from({ length: parts }, (_, index) => Math.floor(total / parts) + (index < total % parts ? 1 : 0));
}

export const SBU_COUNT = 4;
export const GROUPS_PER_SBU = 4;

export type DataSize = { items: number; people: number };

/** `README.md` 10: 100 people at once on 100,000 work items; 200 people for the step beyond. */
export const FULL_SIZE: DataSize = { items: 100_000, people: 200 };

/** How the items and other content are divided (D5). */
export function sizes(size: DataSize) {
  // 30 projects at full size, about 3,333 items each; at least four, one per SBU.
  const projects = Math.min(30, Math.max(SBU_COUNT, Math.round(size.items / 3_333)));
  const scrum = Math.round((projects * 2) / 3);
  return {
    projects,
    /** The first `scrum` projects are Scrum, the rest Kanban. */
    scrum,
    /** Scrum projects with three completed sprints before the run, besides their active one. */
    withHistory: Math.ceil(scrum / 2),
    itemsPerProject: spread(size.items, projects),
    /** Shares of each project's items. */
    epicShare: 0.02,
    subtaskShare: 0.08,
    /** Items in each Scrum project's active sprint. */
    sprintItems: 60,
    groupRestricted: Math.round(size.items * 0.03),
    sealed: Math.round(size.items * 0.005),
    comments: Math.round(size.items * 1.5),
    workLogs: Math.round(size.items * 0.2),
    attachments: Math.round(size.items * 0.02),
    links: Math.round(size.items * 0.05),
    /** Items with custom field values. */
    withFields: Math.round(size.items / 3),
    savedFilters: Math.min(size.people, 100),
    dashboards: Math.min(size.people, 50),
  };
}

/** The SBU of project p, and the SBU it is shared with as Viewer, if any (1.4). */
export const sbuOfProject = (project: number) => project % SBU_COUNT;
export const viewerSbuOf = (project: number) => (project % 10 === 9 ? (project + 1) % SBU_COUNT : null);

/** Each person's SBUs: one by number, and every fourth person a second. */
export function sbusOf(person: number): number[] {
  const first = person % SBU_COUNT;
  return Math.floor(person / SBU_COUNT) % 4 === 3 ? [first, (first + 1) % SBU_COUNT] : [first];
}

/** The admin of SBU n is person n. */
export const sbuAdmin = (sbu: number) => sbu;

/** The lead of project p, who administers it: in the project's SBU and no SBU's admin. */
export const projectLead = (project: number) => SBU_COUNT + project;

/** Who may browse project p: members of its SBU, and of the SBU it is shared with as Viewer. */
export function maySeeProject(person: number, project: number): boolean {
  const mine = sbusOf(person);
  const viewer = viewerSbuOf(project);
  return mine.includes(sbuOfProject(project)) || (viewer !== null && mine.includes(viewer));
}

/** Who does what in a run of `steady` people plus `stress` more for the step beyond (D7). */
export function roles(steady: number, stress: number) {
  const scale = steady / 100;
  const count = (value: number, least = 1) => Math.max(least, Math.round(value * scale));
  const range = (start: number, length: number) => Array.from({ length }, (_, index) => start + index);
  let next = 0;
  const take = (length: number) => {
    const taken = range(next, length);
    next += length;
    return taken;
  };
  // People 0 to 3 run the SBUs, and leads come next, so sprint leads are the first leads.
  const result = {
    admins: take(Math.min(SBU_COUNT, steady)),
    sprintLeads: take(Math.min(6, count(6))),
    browsers: take(Math.min(10, count(10))),
    jobRunners: take(Math.min(4, count(4))),
    writers: take(count(20)),
    readers: [] as number[],
    stressWriters: [] as number[],
    stressReaders: [] as number[],
  };
  result.readers = take(Math.max(0, steady - next));
  const stressWriters = Math.min(stress, Math.round(stress * 0.2));
  result.stressWriters = take(stressWriters);
  result.stressReaders = take(stress - stressWriters);
  return result;
}

/**
 * The writers who lose access part way through (D9): in only one SBU and leading no project, so
 * removing them from the SBU ends all their access. A lead's own Administrator grant would stay.
 */
export function removedWriters(writers: readonly number[], projects: number, count = 5): number[] {
  return writers.filter((person) => sbusOf(person).length === 1 && person >= projectLead(projects)).slice(0, count);
}

/** A person's address, as a proxy would report it (C2). */
export const addressOf = (person: number) => `10.21.${Math.floor(person / 250)}.${(person % 250) + 1}`;

export const emailOf = (person: number) => `load-${String(person).padStart(3, "0")}@example.com`;

const FIRST = ["Ada", "Ben", "Chen", "Dara", "Eli", "Fatima", "Gus", "Hana", "Ivo", "Jun", "Kemal", "Lena", "Mateo", "Nia", "Omar", "Priya", "Quinn", "Rosa", "Sami", "Tove"];
const LAST = ["Abara", "Brandt", "Costa", "Diaz", "Engel", "Foster", "Grant", "Haddad", "Ito", "Jensen", "Kowal", "Lund", "Moreau", "Novak", "Okafor", "Park", "Quist", "Rossi", "Silva", "Tanaka"];

/** Names with many repeated initials. */
export const nameOf = (person: number) => `${FIRST[person % FIRST.length]} ${LAST[Math.floor(person / FIRST.length) % LAST.length]}`;

/** A project's key: LA, LB, ... then LBA and so on, never another project's. */
export function projectKey(project: number): string {
  const letters = (value: number): string => (value < 26 ? String.fromCharCode(65 + value) : letters(Math.floor(value / 26) - 1) + letters(value % 26));
  return `L${letters(project)}`;
}
