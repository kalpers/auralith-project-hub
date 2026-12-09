/** The fictional team "demo:seed" adds alongside the real admin, for varied reporters, assignees,
 * commenters and time loggers (Phase 4 D6, D7 style invitations skipped: these are inserted active
 * directly, as tests do, since there is no one to accept an invitation in a demo). */

export type DemoRole = "product" | "backend" | "frontend" | "qa" | "platform" | "design";

export type DemoPerson = {
  key: string;
  name: string;
  email: string;
  role: DemoRole;
  /** Whether they also administer SBU "North America" (and so every project in it), like Kneale. */
  sbuAdmin: boolean;
};

export const DEMO_PASSWORD = "Auralith-Demo-2026!";

export const DEMO_PEOPLE: readonly DemoPerson[] = [
  { key: "priya", name: "Priya Nair", email: "priya.nair@demo.com", role: "product", sbuAdmin: true },
  { key: "marcus", name: "Marcus Chen", email: "marcus.chen@demo.com", role: "backend", sbuAdmin: false },
  { key: "sofia", name: "Sofia Alvarez", email: "sofia.alvarez@demo.com", role: "backend", sbuAdmin: false },
  { key: "daniel", name: "Daniel Osei", email: "daniel.osei@demo.com", role: "frontend", sbuAdmin: false },
  { key: "hana", name: "Hana Kobayashi", email: "hana.kobayashi@demo.com", role: "qa", sbuAdmin: false },
  { key: "liam", name: "Liam O'Brien", email: "liam.obrien@demo.com", role: "platform", sbuAdmin: false },
  { key: "grace", name: "Grace Okafor", email: "grace.okafor@demo.com", role: "design", sbuAdmin: false },
] as const;

/** Engineers who pick up stories, tasks and bugs, in a fixed rotation (not the product lead). */
export const ENGINEERS = DEMO_PEOPLE.filter((person) => person.role !== "product").map(
  (person) => person.key,
);
