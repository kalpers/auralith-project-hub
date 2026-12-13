import { describe, expect, it } from "vitest";

import { assertLoadDatabaseUrl, assertLoopbackAppUrl } from "../../src/config/tooling-env";
import { actionValue } from "./http-person";
import { viewRule, type LoadData, type LoadItem } from "./load-data";
import {
  FULL_SIZE,
  SBU_COUNT,
  addressOf,
  maySeeProject,
  nameOf,
  projectKey,
  projectLead,
  removedWriters,
  restrictedToken,
  RESTRICTED_TOKEN,
  roles,
  sbuOfProject,
  sbusOf,
  seeded,
  sizes,
  spread,
  viewerSbuOf,
} from "./load-plan";

describe("the load data", () => {
  it("has the size the plan names (D5)", () => {
    const shape = sizes(FULL_SIZE);
    expect(shape.projects).toBe(30);
    expect(shape.itemsPerProject.reduce((sum, count) => sum + count, 0)).toBe(100_000);
    expect(shape.scrum).toBe(20);
    expect(shape.withHistory).toBe(10);
    expect(shape.groupRestricted).toBe(3_000);
    expect(shape.sealed).toBe(500);
    expect(shape.comments).toBe(150_000);
    expect(shape.workLogs).toBe(20_000);
    expect(shape.attachments).toBe(2_000);
  });

  it("has a project in every SBU even when small", () => {
    const shape = sizes({ items: 400, people: 40 });
    expect(shape.projects).toBe(SBU_COUNT);
    expect(new Set(Array.from({ length: shape.projects }, (_, project) => sbuOfProject(project))).size).toBe(SBU_COUNT);
  });

  it("gives each project a lead from its own SBU who runs no SBU", () => {
    for (let project = 0; project < 30; project += 1) {
      expect(sbusOf(projectLead(project))).toContain(sbuOfProject(project));
      expect(projectLead(project)).toBeGreaterThanOrEqual(SBU_COUNT);
    }
  });

  it("gives projects keys of their own", () => {
    const keys = Array.from({ length: 60 }, (_, project) => projectKey(project));
    expect(new Set(keys).size).toBe(60);
    expect(keys.every((key) => /^[A-Z]{2,10}$/.test(key))).toBe(true);
  });

  it("lets a project's SBU and its Viewer SBU browse it, and nobody else", () => {
    const shared = 9;
    const viewer = viewerSbuOf(shared)!;
    const inViewer = Array.from({ length: 200 }, (_, person) => person).find((person) => sbusOf(person).length === 1 && sbusOf(person)[0] === viewer)!;
    expect(maySeeProject(inViewer, shared)).toBe(true);
    const outsider = Array.from({ length: 200 }, (_, person) => person).find(
      (person) => !sbusOf(person).includes(sbuOfProject(0)) && viewerSbuOf(0) === null,
    )!;
    expect(maySeeProject(outsider, 0)).toBe(false);
  });

  it("spreads whole numbers evenly", () => {
    expect(spread(10, 4)).toEqual([3, 3, 2, 2]);
  });

  it("repeats the same choices from the same seed", () => {
    const [first, second] = [seeded(5), seeded(5)];
    expect([first(), first()]).toEqual([second(), second()]);
  });

  it("gives 200 people different names and addresses", () => {
    const people = Array.from({ length: 200 }, (_, person) => person);
    expect(new Set(people.map(nameOf)).size).toBe(200);
    expect(new Set(people.map(addressOf)).size).toBe(200);
    expect(people.every((person) => sbusOf(person).length >= 1)).toBe(true);
  });

  it("marks restricted items with a token that names the item", () => {
    expect([...`a ${restrictedToken(42)} b`.matchAll(new RegExp(RESTRICTED_TOKEN.source, "g"))].map((match) => Number(match[1]))).toEqual([42]);
    expect([...`"${restrictedToken(7)}",`.matchAll(new RegExp(RESTRICTED_TOKEN.source, "g"))].map((match) => Number(match[1]))).toEqual([7]);
  });

  it("doesn't take letters inside a longer word, such as a nonce, for a token", () => {
    expect([..."nonce Xrg512z9Q".matchAll(new RegExp(RESTRICTED_TOKEN.source, "g"))]).toEqual([]);
  });
});

describe("roles in a run", () => {
  it("splits 100 people as D7 says, and 100 more for the step beyond", () => {
    const split = roles(100, 100);
    expect(split.admins).toHaveLength(4);
    expect(split.sprintLeads).toHaveLength(6);
    expect(split.browsers).toHaveLength(10);
    expect(split.jobRunners).toHaveLength(4);
    expect(split.writers).toHaveLength(20);
    expect(split.readers).toHaveLength(56);
    expect(split.stressWriters).toHaveLength(20);
    expect(split.stressReaders).toHaveLength(80);
    const everyone = Object.values(split).flat();
    expect(new Set(everyone).size).toBe(200);
    expect(Math.max(...everyone)).toBe(199);
  });

  it("makes the sprint leads the leads of the first projects", () => {
    expect(roles(100, 0).sprintLeads).toEqual([0, 1, 2, 3, 4, 5].map(projectLead));
  });

  it("removes five writers whose one SBU is their only access (D9)", () => {
    const removed = removedWriters(roles(100, 0).writers, 30);
    expect(removed).toHaveLength(5);
    for (const person of removed) {
      expect(sbusOf(person)).toHaveLength(1);
      expect(person).toBeGreaterThanOrEqual(projectLead(30));
    }
  });
});

describe("who may view an item", () => {
  const data = { items: [] } as unknown as LoadData;
  const item = (hidden: LoadItem["hidden"]): LoadItem => ({ id: "x", key: "LA-1", project: 0, hidden });
  const member = Array.from({ length: 40 }, (_, person) => person).find((person) => sbusOf(person).includes(sbuOfProject(0)))!;
  const outsider = Array.from({ length: 40 }, (_, person) => person).find((person) => !maySeeProject(person, 0))!;

  it("follows the project, a group restriction and the seal", () => {
    const rule = viewRule(data);
    expect(rule(member, item(null))).toBe(true);
    expect(rule(outsider, item(null))).toBe(false);
    expect(rule(member, item({ members: [member] }))).toBe(true);
    expect(rule(member, item({ members: [] }))).toBe(false);
    // A restriction never lets in someone who can't browse the project.
    expect(rule(outsider, item({ members: [outsider] }))).toBe(false);
    expect(rule(member, item("sealed"))).toBe(false);
  });

  it("drops everything for someone removed", () => {
    expect(viewRule(data, new Set([member]))(member, item(null))).toBe(false);
  });
});

describe("a server action's answer", () => {
  it("finds the CallResult in the flight payload", () => {
    expect(actionValue('0:{"a":"$@1","f":"","b":"x"}\n1:{"ok":true,"value":{"outcome":"moved"}}\n')).toEqual({ ok: true, value: { outcome: "moved" } });
    expect(actionValue('0:{"a":"$@1"}\n1:{"ok":false,"message":"Not found or no access."}\n')).toEqual({ ok: false, message: "Not found or no access." });
    expect(actionValue("0:I[1,[],\"x\"]\n")).toBeNull();
  });
});

describe("guards", () => {
  it("refuses anything but the load database", () => {
    expect(() => assertLoadDatabaseUrl("postgresql://a:b@127.0.0.1:5434/auralith_projects_load_test")).not.toThrow();
    expect(() => assertLoadDatabaseUrl("postgresql://a:b@127.0.0.1:5434/auralith_projects_load_try_test")).not.toThrow();
    expect(() => assertLoadDatabaseUrl("postgresql://a:b@127.0.0.1:5434/auralith_projects_test")).toThrow();
    expect(() => assertLoadDatabaseUrl("postgresql://a:b@127.0.0.1:5434/auralith_projects")).toThrow();
    expect(() => assertLoadDatabaseUrl("postgresql://a:b@db.example.com/auralith_projects_load_test")).toThrow();
  });

  it("refuses an app that isn't on this machine", () => {
    expect(() => assertLoopbackAppUrl("http://127.0.0.1:3200")).not.toThrow();
    expect(() => assertLoopbackAppUrl("https://work.example.com")).toThrow();
  });
});
