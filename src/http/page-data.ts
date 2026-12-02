import { notFound } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import { AppError } from "@/infrastructure/errors/app-error";
import { getGroup, listOrganizationGroups, listSbuGroups } from "@/modules/groups/groups";
import { searchPeople } from "@/modules/organization/people";
import { getSettings } from "@/modules/organization/settings";
import { getUser, listUsers } from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";
import {
  getProject,
  getProjectAccess,
  listLeadCandidates,
  listProjects,
} from "@/modules/projects/projects";
import { getSbu, listSbuMembers, listSbus, reviewSbuAccess } from "@/modules/sbus/sbus";

import { loadForPage } from "./current-actor";

export const loadUsersPage = (actor: Actor) => loadForPage(() => listUsers(getDatabase(), actor));

export const loadUserPage = (actor: Actor, userId: string) =>
  loadForPage(() => getUser(getDatabase(), actor, userId));

export const loadSettingsPage = (actor: Actor) =>
  loadForPage(() => getSettings(getDatabase(), actor));

export const loadSbusPage = (actor: Actor) => loadForPage(() => listSbus(getDatabase(), actor));

export const loadSbuPage = (actor: Actor, sbuId: string) =>
  loadForPage(async () => {
    const sbu = await getSbu(getDatabase(), actor, sbuId);
    const may = new Set(sbu.permissions);
    return {
      sbu,
      members: may.has("sbu.view-members")
        ? await listSbuMembers(getDatabase(), actor, sbuId)
        : undefined,
      groups: may.has("sbu.manage-groups")
        ? await listSbuGroups(getDatabase(), actor, sbuId)
        : undefined,
      projects: await listProjects(getDatabase(), actor, { sbuId }),
    };
  });

export const loadSbuPersonPage = (actor: Actor, sbuId: string, userId: string) =>
  loadForPage(async () => ({
    sbu: await getSbu(getDatabase(), actor, sbuId),
    review: await reviewSbuAccess(getDatabase(), actor, { sbuId, userId }),
  }));

export const loadOrganizationGroupsPage = (actor: Actor) =>
  loadForPage(() => listOrganizationGroups(getDatabase(), actor));

export const loadGroupPage = (actor: Actor, groupId: string, find: string) =>
  loadForPage(async () => {
    const group = await getGroup(getDatabase(), actor, groupId);
    const inGroup = new Set(group.members.map((member) => member.userId));
    // An SBU group's members come from the SBU (D3); an organization group's from a search (C5).
    const candidates = group.sbuId
      ? (await listSbuMembers(getDatabase(), actor, group.sbuId))
          .filter((member) => member.status === "active")
          .map((member) => ({ id: member.userId, name: member.name, email: member.email }))
      : find
        ? await searchPeople(getDatabase(), actor, find)
        : [];
    return { group, candidates: candidates.filter((person) => !inGroup.has(person.id)) };
  });

export const loadProjectsPage = (actor: Actor) =>
  loadForPage(async () => ({
    projects: await listProjects(getDatabase(), actor),
    sbus: await listSbus(getDatabase(), actor),
  }));

/** A project by key. A malformed key looks the same as a missing project. */
export function pageKey(value: string): string {
  const key = decodeURIComponent(value);
  if (!/^[A-Z]{2,10}$/.test(key)) notFound();
  return key;
}

export const loadProjectPage = (actor: Actor, key: string) =>
  loadForPage(() => getProject(getDatabase(), actor, key));

export const loadProjectSettingsPage = (actor: Actor, key: string, find: string) =>
  loadForPage(async () => {
    const project = await getProject(getDatabase(), actor, key);
    if (!project.permissions.includes("project.administer")) throw new AppError("not_found");
    return {
      project,
      access: await getProjectAccess(getDatabase(), actor, project.id),
      leads: await listLeadCandidates(getDatabase(), actor, project.id),
      people: find ? await searchPeople(getDatabase(), actor, find) : [],
    };
  });

/** An ID from an address. A malformed one looks the same as a missing one. */
export function pageId(value: string): string {
  if (!z.uuid().safeParse(value).success) notFound();
  return value;
}

/** Text from a query string, cut to a length. */
export function pageText(value: string | string[] | undefined, max = 100): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}
