import { getEmailSettings, getGitHubSettings } from "@/config/runtime";
import { getDatabase } from "@/db";
import { createMailer } from "@/infrastructure/email/mailer";
import { deleteExpiredIdempotencyKeys } from "@/infrastructure/idempotency/run-idempotent";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { deleteOldFinishedJobs, runJobs } from "@/infrastructure/jobs/run-jobs";
import { deleteOldDeliveredEvents, dispatchOutbox } from "@/infrastructure/outbox/dispatch-outbox";
import { getFileStorage } from "@/infrastructure/files/file-storage";
import { createAccountEmailHandlers } from "@/modules/auth/account-emails";
import { createCodeHostHandlers } from "@/modules/code-hosts/code-host-events";
import { codeHostEventDefinitions } from "@/modules/code-hosts/code-host-event-definitions";
import { deleteOldDeliveries } from "@/modules/code-hosts/deliveries";
import { GitHubClient } from "@/modules/code-hosts/github-client";
import { accountEventDefinitions } from "@/modules/auth/account-events";
import { deleteOldSessions } from "@/modules/auth/sessions";
import { removeLeftoverUploads } from "@/modules/files/attachments";
import { createFileHandlers, fileEventDefinitions } from "@/modules/files/file-events";
import { createAnnouncementHandlers, remindDueItems } from "@/modules/notifications/announce";
import { createNotificationEmailHandlers } from "@/modules/notifications/notification-emails";
import { ANNOUNCE_EVENTS, notificationEventDefinitions } from "@/modules/notifications/notification-events";
import { deleteOldNotifications } from "@/modules/notifications/notifications";
import { purgeExpiredTrash } from "@/modules/work-items/trash";
import { cleanUpImports } from "@/workflows/import-csv";

import { repeat } from "./repeat";

const POLL_MS = 5_000;
const CLEANUP_MS = 60 * 60 * 1000;
const REMINDER_MS = 60 * 60 * 1000;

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

/**
 * Notices made from what commands wrote, after commit (Phase 13 D7, D23). Their own claim, so a slow
 * mail server delays no notice.
 */
async function runAnnouncements(): Promise<void> {
  const handlers = createAnnouncementHandlers(getDatabase(), Boolean(getEmailSettings()));
  await dispatchOutbox(getDatabase(), notificationEventDefinitions, handlers, { events: [...ANNOUNCE_EVENTS] });
}

/** Notification email, apart from account email, so neither holds up the other (D23). */
async function runNotificationEmail(): Promise<void> {
  const settings = getEmailSettings();
  if (!settings) return;
  const handlers = createNotificationEmailHandlers(getDatabase(), createMailer(settings));
  await dispatchOutbox(getDatabase(), notificationEventDefinitions, handlers, { events: Object.keys(handlers) });
}

/**
 * GitHub deliveries, catch-ups and refreshes (Phase 23 D4, D5), with their own claim, so a slow GitHub
 * holds up nothing else. With the integration off, they wait (D27).
 */
async function runCodeHosts(): Promise<void> {
  const settings = getGitHubSettings();
  if (!settings) return;
  const handlers = createCodeHostHandlers(getDatabase(), new GitHubClient(settings));
  await dispatchOutbox(getDatabase(), codeHostEventDefinitions, handlers, { events: Object.keys(handlers) });
}

/** Due date reminders, hourly (D12). */
async function runReminders(): Promise<void> {
  await remindDueItems(getDatabase(), { emailEnabled: Boolean(getEmailSettings()) });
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
  // Notices after 90 days (Phase 13 D19).
  await deleteOldNotifications(database);
  // Items in a project's trash for 30 days, with everything about them (Phase 18 D20).
  await purgeExpiredTrash(database);
  // Unfinished uploads after a day, finished imports after a week (Phase 19 C6, D19).
  await cleanUpImports(database);
  // GitHub webhook deliveries after 30 days (Phase 23 D13).
  await deleteOldDeliveries(database);
}

/** Starts the outbox, job runner and cleanup in this process, once (Phase 2 D15). */
export function startBackgroundWorker(): void {
  if (store.auralithProjectsWorker) return;
  store.auralithProjectsWorker = true;
  repeat("account-email", runAccountEmail, POLL_MS);
  repeat("jobs", runKnownJobs, POLL_MS);
  repeat("file-removals", runFileRemovals, POLL_MS);
  repeat("announcements", runAnnouncements, POLL_MS);
  repeat("notification-email", runNotificationEmail, POLL_MS);
  repeat("code-hosts", runCodeHosts, POLL_MS);
  repeat("reminders", runReminders, REMINDER_MS);
  repeat("cleanup", cleanUp, CLEANUP_MS);
}
