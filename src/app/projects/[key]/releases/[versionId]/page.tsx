import { randomUUID } from "node:crypto";

import type { Metadata } from "next";
import Link from "next/link";

import { DateText } from "@/components/dates";
import { Badge, Empty, List, Notice, Section } from "@/components/fields";
import { TypeIcon } from "@/components/item-icons";
import { LiveRefresh } from "@/components/live-refresh";
import {
  CopyNotesButton,
  DeleteVersionForm,
  EditVersionForm,
  ReleaseVersionForm,
  VersionStepForm,
} from "@/components/release-forms";
import { ReleaseProgress, VersionStateBadge } from "@/components/release-progress";
import { Page } from "@/components/signed-in-page";
import { StatusLozenge } from "@/components/status-lozenge";
import { requirePageAccount } from "@/http/current-actor";
import { loadVersionPage, pageId, pageKey, pageText } from "@/http/page-data";
import { releaseNotesText, releaseSearchText, VERSION_STATE_LABELS } from "@/modules/releases/release-rules";

export const metadata: Metadata = { title: "Version" };

/**
 * One version (13.3 to 13.5, Phase 15 D14 to D18): its details, progress, the items the reader can
 * see with it as fix version, release notes, and for people who manage releases the steps of its
 * life: release, unrelease, archive, unarchive and delete.
 */
export default async function VersionPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string; versionId: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const route = await params;
  const requested = Number(pageText((await searchParams).page, 5)) || 1;
  const data = await loadVersionPage(actor, pageKey(route.key), pageId(route.versionId), requested);
  const { project, version, progress } = data;
  const base = `/projects/${project.key}/releases/${version.id}`;
  const search = `/search?q=${encodeURIComponent(releaseSearchText(project.key, "fix version", version.name))}`;
  const busy = data.moving !== null;

  return (
    <Page
      title={version.name}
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
      before={
        <p className="mb-2 text-sm">
          <Link href={`/projects/${project.key}/releases`} className="text-link">
            Releases
          </Link>
        </p>
      }
      actions={
        <>
          <VersionStateBadge state={version.state} label={VERSION_STATE_LABELS[version.state]} />
          {version.overdue && <Badge kind="warning">Overdue</Badge>}
        </>
      }
    >
      <LiveRefresh topic={{ project: project.id }} />

      {data.moving && (
        <Notice kind="info">
          {data.moving.direction === "out"
            ? `Unfinished items are moving to ${data.moving.otherName}: ${data.unfinished} you can see ${data.unfinished === 1 ? "is" : "are"} still to move. This page updates as they move.`
            : `Unfinished items from ${data.moving.otherName} are moving into this version. This page updates as they move.`}
        </Notice>
      )}

      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="font-medium">Start date</dt>
        <dd>{version.startDate ? <DateText value={version.startDate} /> : "None"}</dd>
        <dt className="font-medium">{version.state === "unreleased" ? "Release date" : "Released on"}</dt>
        <dd>{version.releaseDate ? <DateText value={version.releaseDate} /> : "None"}</dd>
        {version.description && (
          <>
            <dt className="font-medium">Description</dt>
            <dd className="break-words whitespace-pre-line">{version.description}</dd>
          </>
        )}
      </dl>
      <div className="mt-4 max-w-md">
        <ReleaseProgress progress={progress} />
      </div>

      <Section title="Items">
        {progress.total === 0 ? (
          <Empty>No items you can see have this as their fix version.</Empty>
        ) : (
          <>
            <p className="mb-2 text-sm">
              <Link href={search} className="text-link">
                Open in search
              </Link>
            </p>
            <List label="Items in this version">
              {data.items.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <TypeIcon icon={item.typeIcon} name={item.typeName} />
                  <Link href={`/items/${item.key}`} className="font-medium text-link">
                    {item.key}
                  </Link>
                  <span className="min-w-0 flex-1 break-words">{item.summary}</span>
                  <StatusLozenge name={item.statusName} category={item.statusCategory} />
                  <span className="text-muted">{item.assigneeName ?? "Unassigned"}</span>
                </li>
              ))}
            </List>
            {data.pages > 1 && (
              <nav aria-label="Pages" className="mt-3 flex items-center gap-3 text-sm">
                {data.page > 1 && (
                  <Link href={`${base}?page=${data.page - 1}`} className="text-link">
                    Previous
                  </Link>
                )}
                <span>
                  Page {data.page} of {data.pages}
                </span>
                {data.page < data.pages && (
                  <Link href={`${base}?page=${data.page + 1}`} className="text-link">
                    Next
                  </Link>
                )}
              </nav>
            )}
          </>
        )}
      </Section>

      <Section title="Release notes">
        <p className="mb-2 text-sm text-muted">
          Finished items you can see, by type.
          {data.unfinished > 0 &&
            ` ${data.unfinished} unfinished ${data.unfinished === 1 ? "item isn't" : "items aren't"} listed.`}
        </p>
        {data.notes.length === 0 ? (
          <Empty>No finished items yet.</Empty>
        ) : (
          <div className="space-y-4">
            {data.notes.map((group) => (
              <div key={group.typeName}>
                <h3 className="mb-1 font-semibold">{group.typeName}</h3>
                <ul className="list-inside list-disc text-sm">
                  {group.items.map((item) => (
                    <li key={item.key}>
                      <Link href={`/items/${item.key}`} className="text-link">
                        {item.key}
                      </Link>{" "}
                      {item.summary}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        <div className="mt-3">
          <CopyNotesButton text={releaseNotesText(project.name, version.name, data.notes)} />
        </div>
      </Section>

      {data.mayManage && (
        <>
          {version.state === "unreleased" && (
            <Section title="Release this version">
              {busy ? (
                <p className="text-sm text-muted">You can release it once the move has finished.</p>
              ) : (
                <ReleaseVersionForm
                  versionId={version.id}
                  version={version.version}
                  releaseDate={version.releaseDate && version.releaseDate >= data.today ? version.releaseDate : data.today}
                  unfinished={data.unfinished}
                  targets={data.moveTargets}
                  requestKey={randomUUID()}
                />
              )}
            </Section>
          )}

          <Section title="Edit version">
            <EditVersionForm
              versionId={version.id}
              version={version.version}
              values={{
                name: version.name,
                description: version.description,
                startDate: version.startDate,
                releaseDate: version.releaseDate,
              }}
            />
          </Section>

          <Section title="More">
            <div className="flex flex-wrap gap-x-4">
              {version.state === "released" && (
                <>
                  <VersionStepForm versionId={version.id} version={version.version} step="unrelease" label="Unrelease" />
                  {!busy && (
                    <VersionStepForm versionId={version.id} version={version.version} step="archive" label="Archive" />
                  )}
                </>
              )}
              {version.state === "archived" && (
                <VersionStepForm versionId={version.id} version={version.version} step="unarchive" label="Unarchive" />
              )}
            </div>
            <p className="text-sm text-muted">A version can be deleted only when no item uses it.</p>
            <DeleteVersionForm versionId={version.id} version={version.version} projectKey={project.key} />
          </Section>
        </>
      )}
    </Page>
  );
}
