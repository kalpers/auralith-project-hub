import { getDatabase } from "@/db";
import { getSettings } from "@/modules/organization/settings";
import { getUser, listUsers } from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";

import { loadForPage } from "./current-actor";

export const loadUsersPage = (actor: Actor) => loadForPage(() => listUsers(getDatabase(), actor));

export const loadUserPage = (actor: Actor, userId: string) =>
  loadForPage(() => getUser(getDatabase(), actor, userId));

export const loadSettingsPage = (actor: Actor) =>
  loadForPage(() => getSettings(getDatabase(), actor));
