import { getEmailSettings } from "@/config/runtime";
import { getDatabase } from "@/db";
import { createMailer } from "@/infrastructure/email/mailer";
import { deleteExpiredIdempotencyKeys } from "@/infrastructure/idempotency/run-idempotent";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { deleteOldFinishedJobs, runJobs } from "@/infrastructure/jobs/run-jobs";
import { deleteOldDeliveredEvents, dispatchOutbox } from "@/infrastructure/outbox/dispatch-outbox";
import { getFileStorage } from "@/infrastructure/files/file-storage";
import { createAccountEmailHandlers } from "@/modules/auth/account-emails";
import { accountEventDefinitions } from "@/modules/auth/account-events";
import { deleteOldSessions } from "@/modules/auth/sessions";
import { removeLeftoverUploads } from "@/modules/files/attachments";
import { createFileHandlers, fileEventDefinitions } from "@/modules/files/file-events";

import { repeat } from "./repeat";

const POLL_MS = 5_000;
const CLEANUP_MS = 60 * 60 * 1000;

// Stored on globalThis so dev-server reloads don't start a second worker.
const store = globalThis as typeof globalThis & { auralithProjectsWorker?: true };

/**
 * Account email has its own claim, limited to its own events, so a slow mail server holds up
 * nothing else. With email off, anything already queued waits until it is on again (D14).
 */
async function runAccountEmail(): Promise<void> {
  const settings = getEmailSettings();
  if (!settings) return;
  const handlers = createAccountEmailHandlers(getDatabase(), createMailer(settings));
  await dispatchOutbox(getDatabase(), accountEventDefinitions, handlers, {
    events: Object.keys(handlers),
  });
}

/** Stored bytes nothing uses any more, removed after commit (Phase 11 D14). Its own claim, too. */
async function runFileRemovals(): Promise<void> {
  const handlers = createFileHandlers(getFileStorage());
  await dispatchOutbox(getDatabase(), fileEventDefinitions, handlers, { events: Object.keys(handlers) });
}

/** Only kinds this version knows (D15). Says whether more may be waiting. */
async function runKnownJobs(): Promise<boolean> {
  const kinds = Object.keys(jobKinds);
  if (kinds.length === 0) return false;
  return (await runJobs(getDatabase(), jobKinds, { kinds })) > 0;
}

async function cleanUp(): Promise<void> {
  const database = getDatabase();
  await deleteOldDeliveredEvents(database);
  await deleteOldFinishedJobs(database);
  await deleteExpiredIdempotencyKeys(database);
  await deleteOldSessions(database);
  // Create-form uploads never used, and bytes stored but never attached (Phase 11 D8, D18).
  await removeLeftoverUploads(database);
}

/** Starts the outbox, job runner and cleanup in this process, once (Phase 2 D15). */
export function startBackgroundWorker(): void {
  if (store.auralithProjectsWorker) return;
  store.auralithProjectsWorker = true;
  repeat("account-email", runAccountEmail, POLL_MS);
  repeat("jobs", runKnownJobs, POLL_MS);
  repeat("file-removals", runFileRemovals, POLL_MS);
  repeat("cleanup", cleanUp, CLEANUP_MS);
}
