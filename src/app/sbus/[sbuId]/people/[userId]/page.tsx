import type { Metadata } from "next";
import Link from "next/link";

import { removeSbuMemberAction } from "@/app/sbus/actions";
import { ActionForm } from "@/components/action-form";
import { Empty, List, Notice, Section } from "@/components/fields";
import { ROLE_LABELS } from "@/components/project-labels";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadSbuPersonPage, pageId } from "@/http/page-data";

export const metadata: Metadata = { title: "Review access" };

/**
 * Removing someone from an SBU, beside the access they keep on its projects in other ways
 * (12.8, Phase 4 D4).
 */
export default async function SbuPersonPage({
  params,
}: {
  params: Promise<{ sbuId: string; userId: string }>;
}) {
  const { actor } = await requirePageAccount();
  const { sbuId, userId } = await params;
  const { sbu, review } = await loadSbuPersonPage(actor, pageId(sbuId), pageId(userId));

  return (
    <Page
      title={review.name}
      before={
        <Link href={`/sbus/${sbu.id}`} className="text-link mb-2 inline-block text-sm">
          {sbu.name}
        </Link>
      }
    >
      <p>{review.isMember ? "A member of this SBU." : "Not a member of this SBU."}</p>
      <Section title="Other access to this SBU's projects">
        {review.grants.length === 0 ? (
          <Empty>None.</Empty>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">
              Remove a direct role in the project&apos;s settings. Organization groups are managed
              by organization administrators.
            </p>
            <List label="Other access">
              {review.grants.map((grant) => (
                <li
                  key={`${grant.projectId}-${grant.groupName ?? "direct"}`}
                  className="px-4 py-2.5"
                >
                  <Link
                    href={`/projects/${grant.projectKey}/settings`}
                    className="text-link font-medium"
                  >
                    {grant.projectName}
                  </Link>
                  : {ROLE_LABELS[grant.role]},{" "}
                  {grant.through === "direct" ? "direct" : `through the group ${grant.groupName}`}
                </li>
              ))}
            </List>
          </>
        )}
      </Section>
      {review.isMember && sbu.permissions.includes("sbu.manage-members") && (
        <Section title="Remove from this SBU">
          <Notice kind="warning">
            Ends access through the SBU and its groups at once. Any access listed above stays until
            you remove it.
          </Notice>
          <ActionForm action={removeSbuMemberAction} submit="Remove from SBU" hideWhenDone>
            <input type="hidden" name="sbuId" value={sbu.id} />
            <input type="hidden" name="userId" value={userId} />
          </ActionForm>
        </Section>
      )}
    </Page>
  );
}
