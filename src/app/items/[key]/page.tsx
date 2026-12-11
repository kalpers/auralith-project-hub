import { Lock, Plus } from "lucide-react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  addChildToEpicAction,
  dismissAccessRequestAction,
  grantAccessRequestAction,
} from "@/app/items/actions";
import { ActionForm } from "@/components/action-form";
import { CustomFieldRows } from "@/components/custom-fields";
import { DateText } from "@/components/dates";
import { Badge, Field, LinkButton, List, Notice, Section } from "@/components/fields";
import {
  AssigneeField,
  ChoiceField,
  DescriptionField,
  Detail,
  DueDateField,
  EpicField,
  EstimateField,
  LabelsField,
  ReleaseListField,
  PersonLink,
  PriorityShown,
  SprintField,
  SummaryField,
  TypeShown,
} from "@/components/item-fields";
import { TypeIcon } from "@/components/item-icons";
import { ProgressBar } from "@/components/epic-chip";
import { ItemActivity } from "@/components/item-activity";
import { ItemDevelopment } from "@/components/item-development";
import { ItemLinks } from "@/components/item-links";
import { ItemAttachments } from "@/components/files/item-attachments";
import { LiveRefresh } from "@/components/live-refresh";
import { ImageSizesProvider } from "@/components/rich-image";
import { ItemWatch } from "@/components/item-watch";
import { RestrictionEditor } from "@/components/restriction-editor";
import { Page } from "@/components/signed-in-page";
import { StatusField } from "@/components/status-field";
import { StatusLozenge } from "@/components/status-lozenge";
import { TimeTracking } from "@/components/time-tracking";
import { deleteItemAction } from "@/app/items/lifecycle-actions";
import { isGitHubEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadItemPage } from "@/http/page-data";
import { ORDER_COOKIE, parseCommentOrder } from "@/modules/comments/comment-rules";
import { imageIdsIn } from "@/modules/files/attachments";
import type { RichText } from "@/modules/work-items/content";
import { formatItemKey, parseItemKey } from "@/modules/work-items/item-rules";

export const metadata: Metadata = { title: "Item" };

/**
 * An item, for anyone who can view it (D4). A missing project, a project the reader can't browse, a
 * missing number and a restricted item all give the same "not found" screen. Kept current by the
 * item's live stream (D17, D19).
 */
export default async function ItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ children?: string | string[]; comments?: string | string[]; commits?: string | string[] }>;
}) {
  const { actor, account } = await requirePageAccount();
  const raw = decodeURIComponent((await params).key);
  const key = parseItemKey(raw);
  if (!key) notFound();
  const canonical = formatItemKey(key.projectKey, key.number);
  if (raw !== canonical) redirect(`/items/${canonical}`);
  const query = await searchParams;
  const count = (value: string | string[] | undefined) =>
    typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : undefined;
  const children = count(query.children);
  // Threads shown, and the order this browser chose (Phase 12 D8).
  const commentCount = count(query.comments);
  const order = parseCommentOrder((await cookies()).get(ORDER_COOKIE)?.value);
  // Commits shown in the Development panel (Phase 23 D15).
  const commitCount = count(query.commits);
  const { item, links, history, restriction, comments, workLogs, watch, development } = await loadItemPage(actor, key, {
    children,
    comments: commentCount,
    order,
    commits: commitCount,
  });
  // An old key, from a move or a key change, shows the item under its current key (Phase 18 C1).
  if (item.key !== canonical) redirect(`/items/${item.key}`);
  const may = new Set(item.permissions);
  const archived = item.project.archived;
  // An archived project accepts no change (Phase 18 D2).
  const mayEdit = may.has("items.edit") && !archived;
  // Images go in the text with "attach files" (Phase 11 D16).
  const uploads = may.has("items.attach")
    ? { place: { itemId: item.id }, maxMegabytes: item.maxUploadMegabytes }
    : undefined;
  const imageSizes = Object.fromEntries(
    item.attachments.map((attachment) => [attachment.id, { width: attachment.width, height: attachment.height }]),
  );
  const usedInText = imageIdsIn(item.description).concat(
    item.customFields.fields.flatMap((field) =>
      field.type === "long-text" ? imageIdsIn(field.value as RichText | null) : [],
    ),
    // Images in comments are the item's attachments too (Phase 12 D1, D5).
    item.commentImages.flatMap((doc) => imageIdsIn(doc)),
  );
  const moreComments = new URLSearchParams();
  if (children) moreComments.set("children", String(children));
  moreComments.set("comments", "COUNT");
  const moreCommits = new URLSearchParams();
  if (children) moreCommits.set("children", String(children));
  if (commentCount) moreCommits.set("comments", String(commentCount));
  moreCommits.set("commits", "COUNT");

  return (
    <Page
      title={item.summary}
      width="wide"
      sidebar={{
        project: {
          key: item.project.key,
          name: item.project.name,
          color: item.project.color,
          mayAdminister: may.has("project.administer"),
          board: item.project.template !== "basic",
        },
      }}
      before={
        <nav aria-label="Where this item is" className="mb-2 text-sm">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li>
              <Link href={`/projects/${item.project.key}/items`} className="text-link">
                {item.project.name}
              </Link>
            </li>
            {item.parent && (
              <li className="before:mr-1.5 before:text-muted before:content-['/']">
                <Link href={`/items/${item.parent.key}`} className="text-link">
                  {item.parent.key}
                </Link>
              </li>
            )}
            <li
              aria-current="page"
              className="inline-flex items-center gap-1.5 before:mr-0 before:text-muted before:content-['/']"
            >
              <TypeIcon icon={item.type.icon} name={item.type.name} />
              <span className="font-medium">{item.key}</span>
              {item.restricted && (
                <Badge kind="warning">
                  <Lock aria-hidden size={12} className="mr-1" />
                  Restricted
                </Badge>
              )}
            </li>
          </ol>
        </nav>
      }
      heading={
        <div className="min-w-0 flex-1">
          <SummaryField
            itemId={item.id}
            value={item.summary}
            mayEdit={mayEdit}
          />
        </div>
      }
    >
      <LiveRefresh topic={{ item: item.id }} />
      {archived && (
        <Notice kind="warning">
          This project is archived, so this item is read only. A project administrator can restore the project.
        </Notice>
      )}
      <ImageSizesProvider sizes={imageSizes}>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <DescriptionField
            itemId={item.id}
            projectId={item.project.id}
            value={item.description}
            names={item.mentionNames}
            mayEdit={mayEdit}
            uploads={uploads}
          />

          <ItemAttachments
            itemId={item.id}
            attachments={item.attachments}
            mayAttach={may.has("items.attach")}
            maxMegabytes={item.maxUploadMegabytes}
            usedInText={usedInText}
          />

          {item.children && (
            <Section title="Child items">
              <ProgressBar progress={item.children.progress} unit={item.estimateUnit} words="beside" />
              {item.children.rows.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No child items.</p>
              ) : (
                <List label="Child items">
                  {item.children.rows.map((child) => (
                    <li key={child.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                      <TypeIcon icon={child.typeIcon} name={child.typeName} />
                      <Link href={`/items/${child.key}`} className="text-link">
                        {child.key}
                      </Link>
                      <span className="min-w-0 flex-1 break-words">{child.summary}</span>
                      <StatusLozenge name={child.statusName} category={child.statusCategory} />
                      <span className="text-muted">{child.assigneeName ?? "Unassigned"}</span>
                    </li>
                  ))}
                </List>
              )}
              {item.children.total > item.children.rows.length && (
                <p className="mt-2 text-sm">
                  Showing {item.children.rows.length} of {item.children.total}.{" "}
                  <Link
                    href={`/items/${item.key}?children=${item.children.limit + 100}`}
                    className="text-link"
                    scroll={false}
                  >
                    Show more
                  </Link>
                </p>
              )}
              {may.has("items.create") && (
                <LinkButton
                  className="mt-3"
                  href={`/projects/${item.project.key}/items/new?parent=${item.key}`}
                >
                  <Plus aria-hidden size={16} />
                  Create child item
                </LinkButton>
              )}
              <ActionForm action={addChildToEpicAction} submit="Add to epic" kind="secondary">
                <input type="hidden" name="epicId" value={item.id} />
                <Field
                  label="Add an existing item"
                  name="childKey"
                  maxLength={30}
                  placeholder={`${item.project.key}-1`}
                  hint="The key of a story, task or bug in this project."
                />
              </ActionForm>
            </Section>
          )}

          {(item.level === "standard" || (item.level === "epic" && item.subtasks.length > 0)) && (
            <Section title="Subtasks">
              {item.subtasks.length === 0 ? (
                <p className="text-sm text-muted">No subtasks.</p>
              ) : (
                <List label="Subtasks">
                  {item.subtasks.map((subtask) => (
                    <li key={subtask.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                      <TypeIcon icon={subtask.typeIcon} name={subtask.typeName} />
                      <Link href={`/items/${subtask.key}`} className="text-link">
                        {subtask.key}
                      </Link>
                      <span className="min-w-0 flex-1 break-words">{subtask.summary}</span>
                      <StatusLozenge name={subtask.statusName} category={subtask.statusCategory} />
                      <span className="text-muted">{subtask.assigneeName ?? "Unassigned"}</span>
                    </li>
                  ))}
                </List>
              )}
              {item.level === "standard" && may.has("items.create") && (
                <LinkButton
                  className="mt-3"
                  href={`/projects/${item.project.key}/items/new?parent=${item.key}`}
                >
                  <Plus aria-hidden size={16} />
                  Create subtask
                </LinkButton>
              )}
            </Section>
          )}

          {item.accessRequests.length > 0 && (
            <Section title="Access requests">
              <p className="mb-2 text-sm text-muted">
                You restricted this item, so you can add these people to it.
              </p>
              <List label="Access requests">
                {item.accessRequests.map((request) => (
                  <li key={request.id} className="px-3 py-2 text-sm">
                    <p>
                      <span className="font-medium">{request.requesterName}</span> asked on{" "}
                      <DateText value={request.createdAt} />
                    </p>
                    {request.note && <p className="mt-1 whitespace-pre-line">{request.note}</p>}
                    <div className="flex flex-wrap gap-x-4">
                      <ActionForm action={grantAccessRequestAction} submit="Add to restriction">
                        <input type="hidden" name="requestId" value={request.id} />
                      </ActionForm>
                      <ActionForm action={dismissAccessRequestAction} submit="Dismiss">
                        <input type="hidden" name="requestId" value={request.id} />
                      </ActionForm>
                    </div>
                  </li>
                ))}
              </List>
            </Section>
          )}

          <ItemLinks itemId={item.id} links={links.links} types={links.types} mayEdit={links.mayEdit} />

          <ItemDevelopment
            development={development}
            enabled={isGitHubEnabled()}
            showMoreHref={`/items/${item.key}?${moreCommits.toString()}`}
          />

          <ItemActivity
            itemId={item.id}
            projectId={item.project.id}
            comments={comments}
            history={history}
            workLogs={workLogs}
            uploads={uploads}
            showMoreHref={`/items/${item.key}?${moreComments.toString()}`}
          />
        </div>

        <aside aria-label="Details" className="min-w-0">
          <ItemWatch itemId={item.id} watch={watch} />
          {!archived && (
            <nav aria-label="Item actions" className="mb-4 flex flex-wrap gap-2">
              <LinkButton href={`/items/${item.key}/clone`} kind="secondary">
                Clone
              </LinkButton>
              {may.has("items.edit") && (
                <LinkButton href={`/items/${item.key}/move`} kind="secondary">
                  Move
                </LinkButton>
              )}
            </nav>
          )}
          {may.has("items.delete") && !archived && (
            <details className="mb-4 rounded-md border border-line px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">Delete this item</summary>
              <p className="mt-2 text-sm">
                It moves to the project&apos;s trash for 30 days{item.subtasks.length > 0 ? ", with its subtasks" : ""}, then is
                removed for good. Type <strong>{item.key}</strong> to confirm.
              </p>
              <ActionForm action={deleteItemAction} submit="Delete item">
                <input type="hidden" name="itemId" value={item.id} />
                <input type="hidden" name="projectKey" value={item.project.key} />
                <Field label="Item key" name="confirmKey" required autoComplete="off" />
              </ActionForm>
            </details>
          )}
          <h2 className="mb-1 text-lg font-semibold">Details</h2>
          <dl className="divide-y divide-line rounded-lg border border-line px-3">
            <Detail label="Status">
              <StatusField
                key={`status-${item.status.id}`}
                itemId={item.id}
                status={item.status}
                moves={item.moves}
                resolutions={item.resolutions}
              />
              {item.status.removed && (
                <p className="mt-1 text-xs text-muted">
                  This status was removed from the workflow. The item is being moved.
                </p>
              )}
            </Detail>
            {item.resolution && (
              <Detail label="Resolution">
                <span className="inline-block pt-1.5">{item.resolution.name}</span>
              </Detail>
            )}
            <ChoiceField
              key={`type-${item.type.id}`}
              itemId={item.id}
              field="type"
              label="Type"
              value={item.type}
              choices={item.types}
              mayEdit={mayEdit}
              show={<TypeShown icon={item.type.icon} name={item.type.name} />}
            />
            <ChoiceField
              key={`priority-${item.priority.id}`}
              itemId={item.id}
              field="priority"
              label="Priority"
              value={item.priority}
              choices={item.priorities}
              mayEdit={mayEdit}
              show={<PriorityShown rank={item.priority.rank} name={item.priority.name} />}
            />
            <AssigneeField
              itemId={item.id}
              projectId={item.project.id}
              value={item.assignee}
              mayAssign={may.has("items.assign")}
            />
            <Detail label="Reporter">
              <span className="inline-block pt-1.5"><PersonLink person={item.reporter} /></span>
            </Detail>
            <LabelsField
              itemId={item.id}
              projectId={item.project.id}
              value={item.labels}
              mayEdit={mayEdit}
            />
            <ReleaseListField
              itemId={item.id}
              field="components"
              label="Components"
              value={item.releases.components}
              choices={item.releaseChoices.components}
              mayEdit={mayEdit}
            />
            <ReleaseListField
              itemId={item.id}
              field="fixVersions"
              label="Fix versions"
              value={item.releases.fixVersions}
              choices={item.releaseChoices.versions}
              mayEdit={mayEdit}
              inherited={item.level === "subtask"}
            />
            <ReleaseListField
              itemId={item.id}
              field="affectsVersions"
              label="Affects versions"
              value={item.releases.affectsVersions}
              choices={item.releaseChoices.versions}
              mayEdit={mayEdit}
              inherited={item.level === "subtask"}
            />
            {item.level !== "epic" && (
              <EpicField
                key={`epic-${item.epic?.id ?? "none"}`}
                itemId={item.id}
                value={item.epic}
                choices={item.epics}
                mayChoose={mayEdit && item.level === "standard"}
                inherited={item.level === "subtask"}
              />
            )}
            <DueDateField
              field="startDate"
              itemId={item.id}
              value={item.startDate}
              shown={<DateText value={item.startDate} />}
              mayEdit={mayEdit}
            />
            <DueDateField
              itemId={item.id}
              value={item.dueDate}
              shown={<DateText value={item.dueDate} />}
              mayEdit={mayEdit}
            />
            <EstimateField
              key={`estimate-${item.estimate}`}
              itemId={item.id}
              value={item.estimate}
              unit={item.estimateUnit}
              mayEdit={mayEdit}
            />
            {item.project.template === "scrum" && (item.plansSprint || item.level === "subtask") && (
              <SprintField
                key={`sprint-${item.sprint?.id ?? "backlog"}`}
                itemId={item.id}
                value={item.sprint}
                choices={item.sprints}
                mayChoose={mayEdit && item.plansSprint}
                inherited={item.level === "subtask"}
              />
            )}
            <CustomFieldRows
              itemId={item.id}
              projectId={item.project.id}
              fields={item.customFields.fields}
              people={item.customFields.people}
              mentionNames={item.mentionNames}
              mayEdit={mayEdit}
              uploads={uploads}
            />
            <Detail label="Created">
              <span className="inline-block pt-1.5">
                <DateText value={item.createdAt} time />
              </span>
            </Detail>
            <Detail label="Updated">
              <span className="inline-block pt-1.5">
                <DateText value={item.updatedAt} time />
              </span>
            </Detail>
          </dl>

          <TimeTracking itemId={item.id} time={item.time} />

          {restriction && (
            <details className="mt-6 rounded-lg border border-line px-3 py-2" open={item.restricted}>
              <summary className="cursor-pointer font-semibold">Who can see this item</summary>
              {restriction.inherited ? (
                <p className="mt-2 text-sm">
                  A subtask can be seen by the same people as its parent
                  {item.parent && (
                    <>
                      , <Link href={`/items/${item.parent.key}`} className="text-link">{item.parent.key}</Link>
                    </>
                  )}
                  . {restriction.restricted ? "Its parent is restricted." : "Its parent isn't restricted."}
                </p>
              ) : (
                <>
                  <p className="mt-2 text-sm">
                    {restriction.restricted ? (
                      <>
                        Restricted by {restriction.setByName} on{" "}
                        <DateText value={restriction.setAt} />.
                      </>
                    ) : (
                      "Everyone who can browse the project can see it."
                    )}
                  </p>
                  <RestrictionEditor
                    key={`${restriction.restricted}-${restriction.people.length}-${restriction.groups.length}`}
                    itemId={item.id}
                    projectId={item.project.id}
                    me={{ id: actor.userId, name: account.name }}
                    restricted={restriction.restricted}
                    people={restriction.people}
                    groups={restriction.groups}
                    availableGroups={restriction.availableGroups}
                  />
                </>
              )}
            </details>
          )}
        </aside>
      </div>
      </ImageSizesProvider>
    </Page>
  );
}
