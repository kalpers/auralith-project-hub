"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import {
  connectRepository,
  disconnectRepository,
  refreshFromGitHub,
  syncAgain,
} from "@/modules/code-hosts/connections";

/** The GitHub settings screen's forms (Phase 23 D6, D25). Authorization is in the module. */

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));

function refresh(): void {
  revalidatePath("/admin/github");
}

export async function connectRepositoryAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      const { connected } = await connectRepository(getDatabase(), actor, {
        repositoryId: id(form, "repositoryId"),
        projectId: id(form, "projectId"),
      });
      refresh();
      return { message: connected ? "Connected. Recent history is being read from GitHub." : "Already connected." };
    },
    {
      conflict: "GitHub no longer lets the App read this repository.",
      archived: "This project is archived, so it can't be connected.",
      not_found: "This repository or project no longer exists.",
    },
  );
}

export async function disconnectRepositoryAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const { disconnected } = await disconnectRepository(getDatabase(), actor, {
      repositoryId: id(form, "repositoryId"),
      projectId: id(form, "projectId"),
    });
    refresh();
    return {
      message: disconnected
        ? "Disconnected. Its links to the project's items are being removed."
        : "It was already disconnected.",
    };
  });
}

export async function syncAgainAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await syncAgain(getDatabase(), actor, { repositoryId: id(form, "repositoryId") });
      refresh();
      return { message: "Syncing. Recent history is being read from GitHub." };
    },
    { conflict: "This repository was synced in the last 10 minutes, or GitHub no longer lets the App read it." },
  );
}

export async function refreshFromGitHubAction() {
  return runAction(async (actor) => {
    await refreshFromGitHub(getDatabase(), actor);
    refresh();
    return { message: "Reading the App's installations from GitHub. Reload in a minute to see them." };
  });
}
