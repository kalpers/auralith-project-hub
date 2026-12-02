import type { Metadata } from "next";
import Link from "next/link";

import { createGroupAction } from "@/app/sbus/actions";
import { ActionForm } from "@/components/action-form";
import { Empty, Field, List, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadOrganizationGroupsPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Organization groups" };

/** Organization groups, managed by organization admins (12.1). */
export default async function OrganizationGroupsPage() {
  const { actor } = await requirePageAccount();
  const groups = await loadOrganizationGroupsPage(actor);

  return (
    <Page title="Organization groups" sidebar="admin">
      {groups.length === 0 ? (
        <Empty>No organization groups yet.</Empty>
      ) : (
        <List label="Organization groups">
          {groups.map((group) => (
            <li key={group.id} className="px-4 py-2.5">
              <Link href={`/groups/${group.id}`} className="text-link font-medium">
                {group.name}
              </Link>{" "}
              <span className="text-sm text-muted">
                {group.memberCount} {group.memberCount === 1 ? "member" : "members"}
              </span>
            </li>
          ))}
        </List>
      )}
      <Section title="New group">
        <ActionForm action={createGroupAction} submit="Create group">
          <Field label="Group name" name="name" maxLength={100} />
        </ActionForm>
      </Section>
    </Page>
  );
}
