import type { Metadata } from "next";

import {
  connectRepositoryAction,
  disconnectRepositoryAction,
  refreshFromGitHubAction,
  syncAgainAction,
} from "@/app/admin/github/actions";
import { ActionForm } from "@/components/action-form";
import { DateText } from "@/components/dates";
import { Badge, Empty, List, Notice, Section, Select } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { isGitHubEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadGitHubPage } from "@/http/page-data";

export const metadata: Metadata = { title: "GitHub" };

/**
 * The GitHub integration (Phase 23 D6, D25), for people with `code-hosts.manage`: where the App is
 * installed, which repositories feed which projects, and whether deliveries are arriving. Nothing
 * here opens a project's items.
 */
export default async function GitHubPage() {
  const { actor } = await requirePageAccount();
  const setup = await loadGitHubPage(actor);
  const enabled = isGitHubEnabled();
  const { deliveries } = setup;

  return (
    <Page title="GitHub" sidebar="admin">
      {enabled ? (
        <Notice kind="info">
          Branches, commits and pull requests that name an item&apos;s key show on that item, when their repository is
          connected to its project. Everyone who can view the item can see them.
        </Notice>
      ) : (
        <Notice kind="warning">
          The GitHub connection is off. Set the GitHub settings described in docs/GitHub-Integration.md and restart
          to turn it on. What was already linked still shows on items.
        </Notice>
      )}

      <Section title="Deliveries">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">Last received</dt>
          <dd>{deliveries.lastReceivedAt ? <DateText value={deliveries.lastReceivedAt} time /> : "Never"}</dd>
          <dt className="text-muted">Failed in the last 7 days</dt>
          <dd>{deliveries.failedThisWeek}</dd>
          <dt className="text-muted">Waiting over 15 minutes</dt>
          <dd>{deliveries.waiting}</dd>
        </dl>
        {enabled && (
          <ActionForm action={refreshFromGitHubAction} submit="Refresh from GitHub" kind="secondary" />
        )}
      </Section>

      <Section title="Installations and repositories">
        {setup.installations.length === 0 ? (
          <Empty>
            The App isn&apos;t installed anywhere yet. Install it on a GitHub organization or account, then choose
            Refresh from GitHub.
          </Empty>
        ) : (
          setup.installations.map((installation) => (
            <div key={installation.id} className="mb-8">
              <h3 className="mb-2 flex flex-wrap items-center gap-2 font-semibold">
                {installation.login}
                <span className="text-sm font-normal text-muted">{installation.type}</span>
                {installation.suspended && <Badge kind="warning">Suspended</Badge>}
                {installation.removed && <Badge kind="danger">Uninstalled</Badge>}
              </h3>
              {installation.repositories.length === 0 ? (
                <Empty>The App can&apos;t read any repository here.</Empty>
              ) : (
                <List label={`Repositories of ${installation.login}`}>
                  {installation.repositories.map((repository) => {
                    const connectedIds = new Set(repository.projects.map((project) => project.id));
                    const choices = setup.projects.filter((project) => !connectedIds.has(project.id));
                    return (
                      <li key={repository.id} aria-label={`Repository: ${repository.fullName}`} className="px-4 py-3">
                        <p className="flex flex-wrap items-center gap-2 font-medium break-all">
                          {repository.fullName}
                          {repository.private && <Badge>Private</Badge>}
                          {!repository.available && <Badge kind="warning">Not readable</Badge>}
                        </p>
                        <p className="text-sm text-muted">
                          Last delivery:{" "}
                          {repository.lastDeliveryAt ? <DateText value={repository.lastDeliveryAt} time /> : "none"} · Last
                          synced: {repository.lastSyncedAt ? <DateText value={repository.lastSyncedAt} time /> : "never"}
                        </p>
                        {repository.projects.length > 0 ? (
                          <ul className="mt-2 space-y-1 text-sm" aria-label={`Projects connected to ${repository.fullName}`}>
                            {repository.projects.map((project) => (
                              <li key={project.id} className="flex flex-wrap items-center gap-x-3">
                                <span>
                                  {project.key} · {project.name}
                                </span>
                                <ActionForm
                                  action={disconnectRepositoryAction}
                                  submit={`Disconnect ${project.key}`}
                                  kind="secondary"
                                >
                                  <input type="hidden" name="repositoryId" value={repository.id} />
                                  <input type="hidden" name="projectId" value={project.id} />
                                </ActionForm>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-2 text-sm">Not connected to any project.</p>
                        )}
                        {repository.available && choices.length > 0 && (
                          <ActionForm action={connectRepositoryAction} submit="Connect to project">
                            <input type="hidden" name="repositoryId" value={repository.id} />
                            <Select label={`Project for ${repository.fullName}`} name="projectId" required defaultValue="">
                              <option value="" disabled>
                                Choose a project
                              </option>
                              {choices.map((project) => (
                                <option key={project.id} value={project.id}>
                                  {project.key} · {project.name}
                                </option>
                              ))}
                            </Select>
                          </ActionForm>
                        )}
                        {enabled && repository.available && repository.projects.length > 0 && (
                          <ActionForm action={syncAgainAction} submit={`Sync ${repository.fullName} again`} kind="secondary">
                            <input type="hidden" name="repositoryId" value={repository.id} />
                          </ActionForm>
                        )}
                      </li>
                    );
                  })}
                </List>
              )}
            </div>
          ))
        )}
      </Section>
    </Page>
  );
}
