"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { isEmailEnabled } from "@/config/runtime";
import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import {
  addGroupMember,
  createGroup,
  deleteGroup,
  removeGroupMember,
  renameGroup,
} from "@/modules/groups/groups";
import { emailInput, nameInput } from "@/modules/organization/user-input";
import {
  addSbuMember,
  createSbu,
  removeSbuMember,
  renameSbu,
  renewSbuInvitation,
  setSbuRole,
} from "@/modules/sbus/sbus";

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));
const version = (form: FormData) => z.coerce.number().int().positive().parse(text(form, "version"));
const delivery = (form: FormData) => z.enum(["email", "shown"]).parse(text(form, "delivery"));
const linkMessage = (link?: string) => (link ? "Link created." : "The email will be sent shortly.");
const nameTaken = {
  conflict: "This name is in use, or it was changed elsewhere. Reload and try again.",
};

/** SBU, group and membership screens (Phase 4). */
function refresh(): void {
  revalidatePath("/", "layout");
}

export async function createSbuAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await createSbu(getDatabase(), actor, nameInput.parse(text(form, "name")));
    refresh();
    return { message: "SBU created." };
  }, nameTaken);
}

export async function renameSbuAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await renameSbu(getDatabase(), actor, {
      sbuId: id(form, "sbuId"),
      name: nameInput.parse(text(form, "name")),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Renamed." };
  }, nameTaken);
}

export async function addSbuMemberAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      const { outcome, link } = await addSbuMember(getDatabase(), actor, {
        sbuId: id(form, "sbuId"),
        email: emailInput.parse(text(form, "email")),
        name: nameInput.parse(text(form, "name")),
        delivery: delivery(form),
        emailEnabled: isEmailEnabled(),
      });
      refresh();
      return {
        message: outcome === "added" ? "Added." : `Invited. ${linkMessage(link)}`,
        link,
      };
    },
    { conflict: "This person is already a member, or can't be added." },
  );
}

export async function renewSbuInvitationAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      const { link } = await renewSbuInvitation(getDatabase(), actor, {
        sbuId: id(form, "sbuId"),
        userId: id(form, "userId"),
        delivery: delivery(form),
        emailEnabled: isEmailEnabled(),
      });
      return { message: linkMessage(link), link };
    },
    { conflict: "Only an organization administrator can renew this invitation." },
  );
}

const lastAdmin = { conflict: "This can't be done now. The SBU must keep an active administrator." };

export async function setSbuRoleAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await setSbuRole(getDatabase(), actor, {
      sbuId: id(form, "sbuId"),
      userId: id(form, "userId"),
      role: z.enum(["member", "admin"]).parse(text(form, "role")),
      emailEnabled: isEmailEnabled(),
    });
    refresh();
    return { message: "Saved." };
  }, lastAdmin);
}

export async function removeSbuMemberAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await removeSbuMember(getDatabase(), actor, {
      sbuId: id(form, "sbuId"),
      userId: id(form, "userId"),
    });
    // Not reloaded, so the list of access they still have stays on screen.
    return { message: "Removed from the SBU." };
  }, lastAdmin);
}

export async function createGroupAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await createGroup(getDatabase(), actor, {
      sbuId: text(form, "sbuId") ? id(form, "sbuId") : null,
      name: nameInput.parse(text(form, "name")),
    });
    refresh();
    return { message: "Group created." };
  }, nameTaken);
}

export async function renameGroupAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await renameGroup(getDatabase(), actor, {
      groupId: id(form, "groupId"),
      name: nameInput.parse(text(form, "name")),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Renamed." };
  }, nameTaken);
}

export async function deleteGroupAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    // The page for this group no longer exists, so it isn't reloaded here.
    await deleteGroup(getDatabase(), actor, id(form, "groupId"));
    return { message: "Group deleted." };
  });
}

export async function addGroupMemberAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await addGroupMember(getDatabase(), actor, {
        groupId: id(form, "groupId"),
        userId: id(form, "userId"),
        emailEnabled: isEmailEnabled(),
      });
      refresh();
      return { message: "Added." };
    },
    { conflict: "This person is already in the group." },
  );
}

export async function removeGroupMemberAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await removeGroupMember(getDatabase(), actor, {
      groupId: id(form, "groupId"),
      userId: id(form, "userId"),
    });
    refresh();
    return { message: "Removed." };
  });
}
