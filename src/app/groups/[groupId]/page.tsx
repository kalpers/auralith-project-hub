import type { Metadata } from "next";
import Link from "next/link";

import {
  addGroupMemberAction,
  deleteGroupAction,
  removeGroupMemberAction,
  renameGroupAction,
} from "@/app/sbus/actions";
import { ActionForm } from "@/components/action-form";
import { Empty, Field, List, Notice, Section } from "@/components/fields";
import { PeopleSearch } from "@/components/people-search";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadGroupPage, pageId, pageText } from "@/http/page-data";

export const metadata: Metadata = { title: "Group" };

/** A group, for whoever manages it (12.1). Missing and unmanaged groups are both not found. */
export default async function GroupPage({
  params,
  searchParams,
}: {
  params: Promise<{ groupId: string }>;
  searchParams: Promise<{ find?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const find = pageText((await searchParams).find);
  const { group, candidates } = await loadGroupPage(actor, pageId((await params).groupId), find);
  const id = <input type="hidden" name="groupId" value={group.id} />;

  return (
    <Page
      title={group.name}
      sidebar={group.sbuId ? undefined : "admin"}
      before={
        group.sbuId ? (
          <Link href={`/sbus/${group.sbuId}`} className="text-link mb-2 inline-block text-sm">
            Back to the SBU
          </Link>
        ) : (
          <Link href="/admin/groups" className="text-link mb-2 inline-block text-sm">
            Organization groups
          </Link>
        )
      }
    >
      <Section title="Members">
        {group.members.length === 0 ? (
          <Empty>No members yet.</Empty>
        ) : (
          <List label="Members">
            {group.members.map((member) => (
              <li
                key={member.userId}
                aria-label={member.name}
                className="flex flex-wrap items-center justify-between gap-x-4 px-4"
              >
                <span>
                  <span className="font-medium">{member.name}</span>{" "}
                  <span className="break-all text-sm text-muted">{member.email}</span>
                </span>
                <ActionForm action={removeGroupMemberAction} submit="Remove">
                  {id}
                  <input type="hidden" name="userId" value={member.userId} />
                </ActionForm>
              </li>
            ))}
          </List>
        )}
      </Section>
      <Section title="Add people">
        {group.sbuId ? (
          <p className="text-sm text-muted">Members of an SBU group must belong to the SBU.</p>
        ) : (
          <PeopleSearch query={find} />
        )}
        <ul>
          {candidates.map((person) => (
            <li
              key={person.id}
              className="flex flex-wrap items-center justify-between gap-x-4 border-b border-line"
            >
              <span>
                {person.name} <span className="text-sm text-muted">{person.email}</span>
              </span>
              <ActionForm action={addGroupMemberAction} submit={`Add ${person.name}`}>
                {id}
                <input type="hidden" name="userId" value={person.id} />
              </ActionForm>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Settings">
        <ActionForm action={renameGroupAction} submit="Rename group">
          {id}
          <input type="hidden" name="version" value={group.version} />
          <Field label="Group name" name="name" defaultValue={group.name} maxLength={100} />
        </ActionForm>
        <Notice kind="danger">
          Deleting this group ends the access it gives to {group.projectCount}{" "}
          {group.projectCount === 1 ? "project" : "projects"}. It can&apos;t be undone.
        </Notice>
        <ActionForm action={deleteGroupAction} submit="Delete group" hideWhenDone>
          {id}
        </ActionForm>
      </Section>
    </Page>
  );
}
