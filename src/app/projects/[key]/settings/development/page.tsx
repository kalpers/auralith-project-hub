import type { Metadata } from "next";

import { DateText } from "@/components/dates";
import { Badge, Empty, List, Notice } from "@/components/fields";
import { SettingsTabs } from "@/components/settings-tabs";
import { Page } from "@/components/signed-in-page";
import { gitHubWebUrl, isGitHubEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectRepositoriesPage, pageKey } from "@/http/page-data";
import { safeGitHubLink } from "@/modules/code-hosts/code-host-rules";

export const metadata: Metadata = { title: "GitHub" };

/**
 * The GitHub repositories connected to a project, read only, for people who administer it (Phase 23
 * D6, D25). Organization admins connect and disconnect them.
 */
export default async function ProjectGitHubPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project, repositories } = await loadProjectRepositoriesPage(actor, pageKey((await params).key));
  const webUrl = gitHubWebUrl();

  return (
    <Page
      title={`${project.name}: settings`}
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: true,
          board: project.template !== "basic",
        },
      }}
    >
      <SettingsTabs
        projectKey={project.key}
        current="/development"
        openRequests={project.openRequests}
        board={project.template !== "basic"}
      />
      <h2 className="mb-3 text-lg font-semibold">GitHub repositories</h2>
      <Notice kind="info">
        Branches, commits and pull requests in these repositories that name an item&apos;s key, such as{" "}
        {project.key}-1, show on that item. An organization administrator connects and disconnects repositories.
      </Notice>
      {!isGitHubEnabled() && <Notice kind="warning">The GitHub connection is off for this site.</Notice>}
      {repositories.length === 0 ? (
        <Empty>No repository is connected to this project.</Empty>
      ) : (
        <List label="Connected repositories">
          {repositories.map((repository) => {
            const link = safeGitHubLink(repository.htmlUrl, webUrl);
            return (
              <li key={repository.fullName} className="px-3 py-2 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium break-all">
                  {link ? (
                    <a href={link} target="_blank" rel="noopener noreferrer" className="text-link">
                      {repository.fullName}
                      <span className="sr-only"> (opens GitHub in a new tab)</span>
                    </a>
                  ) : (
                    repository.fullName
                  )}
                  {!repository.available && <Badge kind="warning">Not readable</Badge>}
                </p>
                <p className="text-muted">
                  Connected <DateText value={repository.connectedAt} /> · Last delivery:{" "}
                  {repository.lastDeliveryAt ? <DateText value={repository.lastDeliveryAt} time /> : "none"} · Last
                  synced: {repository.lastSyncedAt ? <DateText value={repository.lastSyncedAt} time /> : "never"}
                </p>
              </li>
            );
          })}
        </List>
      )}
    </Page>
  );
}
