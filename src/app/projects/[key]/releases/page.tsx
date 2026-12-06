import type { Metadata } from "next";
import Link from "next/link";

import { DateText } from "@/components/dates";
import { Badge, Empty, List, Section } from "@/components/fields";
import { LiveRefresh } from "@/components/live-refresh";
import { CreateVersionForm } from "@/components/release-forms";
import { ReleaseProgress } from "@/components/release-progress";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadReleasesPage, pageKey } from "@/http/page-data";
import { VERSION_STATES, type VersionState } from "@/modules/releases/release-rules";

export const metadata: Metadata = { title: "Releases" };

const SECTIONS: Record<VersionState, { title: string; empty: string }> = {
  unreleased: { title: "Unreleased", empty: "No unreleased versions." },
  released: { title: "Released", empty: "No released versions." },
  archived: { title: "Archived", empty: "No archived versions." },
};

/**
 * A project's versions (13.1, 13.4, Phase 15 D18): unreleased, released and archived, each with
 * its dates and progress over the items the reader can see. People who manage releases can add one.
 */
export default async function ReleasesPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const data = await loadReleasesPage(actor, pageKey((await params).key));
  const { project } = data;

  return (
    <Page
      title="Releases"
      width="wide"
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: project.mayAdminister,
          board: project.template !== "basic",
        },
      }}
    >
      <LiveRefresh topic={{ project: project.id }} />
      <p className="text-sm text-muted">
        Versions group the work that ships together. Progress counts the items you can see.
      </p>

      {VERSION_STATES.map((state) => {
        const versions = data.versions.filter((version) => version.state === state);
        if (state === "archived" && versions.length === 0) return null;
        const list =
          versions.length === 0 ? (
            <Empty>{SECTIONS[state].empty}</Empty>
          ) : (
            <List label={`${SECTIONS[state].title} versions`}>
              {versions.map((version) => (
                <li key={version.id} className="flex flex-wrap items-start justify-between gap-3 px-3 py-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/projects/${project.key}/releases/${version.id}`}
                        className="font-medium break-words text-link"
                      >
                        {version.name}
                      </Link>
                      {version.overdue && <Badge kind="warning">Overdue</Badge>}
                    </p>
                    <p className="text-sm text-muted">
                      {version.startDate && (
                        <>
                          Starts <DateText value={version.startDate} />
                          {version.releaseDate && ". "}
                        </>
                      )}
                      {version.releaseDate && (
                        <>
                          {state === "unreleased" ? "Release " : "Released "}
                          <DateText value={version.releaseDate} />
                        </>
                      )}
                      {!version.startDate && !version.releaseDate && "No dates"}
                    </p>
                    {version.description && (
                      <p className="mt-1 text-sm break-words whitespace-pre-line">{version.description}</p>
                    )}
                  </div>
                  <ReleaseProgress progress={version.progress} />
                </li>
              ))}
            </List>
          );
        // Archived versions are tidied away, collapsed (D18).
        return state === "archived" ? (
          <details key={state} className="mt-10">
            <summary className="cursor-pointer border-b border-line pb-2 text-lg font-semibold">
              Archived ({versions.length})
            </summary>
            <div className="mt-3">{list}</div>
          </details>
        ) : (
          <Section key={state} title={SECTIONS[state].title}>
            {list}
          </Section>
        );
      })}

      {data.mayManage && (
        <Section title="Add a version">
          <CreateVersionForm projectId={project.id} projectKey={project.key} />
        </Section>
      )}
    </Page>
  );
}
