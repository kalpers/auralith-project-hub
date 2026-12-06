import { eq } from "drizzle-orm";

import type { Database } from "@/db";
import { organizations } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { queueJob } from "@/infrastructure/jobs/queue-job";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { requestEmail } from "@/modules/auth/account-events";
import { MAX_UPLOAD_MEGABYTES, MIN_UPLOAD_MEGABYTES } from "@/modules/files/file-rules";
import { isTimeZone } from "@/modules/notifications/notification-rules";
import { requirePermission, type Actor } from "@/modules/permissions/authorize";
import { SEARCH_REBUILD_JOB, searchJobKinds } from "@/modules/search/entries";
import { isSearchLanguage, type SearchLanguage } from "@/modules/search/search-rules";

import { countPeopleWithoutTwoStep } from "./users";

export async function getSettings(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "organization.manage-settings");
    const [settings] = await tx
      .select({
        name: organizations.name,
        requireTwoStep: organizations.requireTwoStep,
        maxUploadMegabytes: organizations.maxUploadMegabytes,
        timeZone: organizations.timeZone,
        searchLanguage: organizations.searchLanguage,
        version: organizations.version,
      })
      .from(organizations)
      .where(eq(organizations.id, organizationId));
    return {
      ...settings,
      peopleWithoutTwoStep: await countPeopleWithoutTwoStep(tx, organizationId),
    };
  });
}

/** Requiring two-step applies to existing sessions at once. The admin must have it set up first. */
export async function updateSettings(
  database: Database,
  actor: Actor | null,
  input: {
    name: string;
    requireTwoStep: boolean;
    /** The largest upload, 1 to 500 MB (10.2, Phase 11 D7). Left out, unchanged. */
    maxUploadMegabytes?: number;
    /** An IANA time zone for due date reminders (Phase 13 C2, D25). Left out, unchanged. */
    timeZone?: string;
    /** How search finds words (Phase 14 D12). Left out, unchanged. A change rebuilds the index. */
    searchLanguage?: SearchLanguage;
    expectedVersion: number;
  },
): Promise<void> {
  const megabytes = input.maxUploadMegabytes;
  if (
    megabytes !== undefined &&
    !(Number.isInteger(megabytes) && megabytes >= MIN_UPLOAD_MEGABYTES && megabytes <= MAX_UPLOAD_MEGABYTES)
  ) {
    throw new AppError("validation_failed");
  }
  const timeZone = input.timeZone;
  if (timeZone !== undefined && !isTimeZone(timeZone)) throw new AppError("validation_failed");
  const language = input.searchLanguage;
  if (language !== undefined && !isSearchLanguage(language)) throw new AppError("validation_failed");
  await withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "organization.manage-settings");
    const [current] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, user.organizationId));
    if (input.requireTwoStep && !current.requireTwoStep && !user.hasTwoStep) {
      throw new AppError("conflict");
    }
    await updateVersioned(
      tx,
      organizations,
      { id: user.organizationId, expectedVersion: input.expectedVersion },
      {
        name: input.name,
        requireTwoStep: input.requireTwoStep,
        ...(megabytes !== undefined && { maxUploadMegabytes: megabytes }),
        ...(timeZone !== undefined && { timeZone }),
        ...(language !== undefined && { searchLanguage: language }),
      },
    );
    if (language !== undefined && language !== current.searchLanguage && isSearchLanguage(current.searchLanguage)) {
      // Entries written from now on use the new language; the job rebuilds the rest.
      await queueJob(tx, searchJobKinds, {
        organizationId: user.organizationId,
        kind: SEARCH_REBUILD_JOB,
        input: {},
        requestedByUserId: user.id,
      });
      await writeAuditEvent(tx, {
        organizationId: user.organizationId,
        event: "organization.search-language-changed",
        actor: { type: "user", userId: user.id },
        target: { type: "organization", id: user.organizationId },
        details: { from: current.searchLanguage, to: language },
        requestId: actor!.requestId,
      });
    }
    if (timeZone !== undefined && timeZone !== current.timeZone) {
      await writeAuditEvent(tx, {
        organizationId: user.organizationId,
        event: "organization.time-zone-changed",
        actor: { type: "user", userId: user.id },
        target: { type: "organization", id: user.organizationId },
        details: { from: current.timeZone, to: timeZone },
        requestId: actor!.requestId,
      });
    }
    if (megabytes !== undefined && megabytes !== current.maxUploadMegabytes) {
      await writeAuditEvent(tx, {
        organizationId: user.organizationId,
        event: "organization.upload-limit-changed",
        actor: { type: "user", userId: user.id },
        target: { type: "organization", id: user.organizationId },
        details: { from: current.maxUploadMegabytes, to: megabytes },
        requestId: actor!.requestId,
      });
    }

    const changes = [
      input.name !== current.name && ("organization.name-changed" as const),
      input.requireTwoStep !== current.requireTwoStep &&
        (input.requireTwoStep
          ? ("organization.two-step-required" as const)
          : ("organization.two-step-optional" as const)),
    ];
    for (const event of changes) {
      if (!event) continue;
      await writeAuditEvent(tx, {
        organizationId: user.organizationId,
        event,
        actor: { type: "user", userId: user.id },
        target: { type: "organization", id: user.organizationId },
        details: {},
        requestId: actor!.requestId,
      });
    }
  });
}

/** Sends a test email to the admin who asked. */
export async function sendTestEmail(
  database: Database,
  actor: Actor | null,
  emailEnabled: boolean,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "organization.manage-settings");
    if (!emailEnabled) throw new AppError("conflict");
    await requestEmail(tx, "account.test-email-requested", user);
  });
}
