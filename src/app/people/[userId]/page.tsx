import type { Metadata } from "next";
import Link from "next/link";

import { removeProfileItemAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/action-form";
import { Avatar } from "@/components/avatar";
import { Badge, Section } from "@/components/fields";
import { ItemRows } from "@/components/home-item-list";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadProfilePage } from "@/http/page-data";

export const metadata: Metadata = { title: "Profile" };

/**
 * A person's profile, for anyone signed in (15.2, Phase 17 D9 to D12). Never an email address. The
 * recent work and SBUs are what the viewer may see, so two people can see different things.
 */
export default async function ProfilePage({ params }: { params: Promise<{ userId: string }> }) {
  const { actor, account } = await requirePageAccount();
  const profile = await loadProfilePage(actor, (await params).userId);

  if (profile.anonymized) {
    return (
      <Page title={profile.name}>
        <p className="text-sm text-muted">This account was anonymized.</p>
      </Page>
    );
  }
  const id = <input type="hidden" name="userId" value={profile.id} />;

  return (
    <Page
      title={profile.name}
      heading={
        <div className="flex min-w-0 items-center gap-4">
          <Avatar name={profile.name} size={72} photo={profile.photo} />
          <div className="min-w-0">
            <h1 className="text-2xl leading-tight font-bold tracking-tight break-words sm:text-[1.75rem]">
              {profile.name}
              {profile.deactivated && (
                <>
                  {" "}
                  <Badge>Deactivated</Badge>
                </>
              )}
            </h1>
            {profile.title && <p className="text-muted break-words" data-testid="profile-title">{profile.title}</p>}
          </div>
        </div>
      }
      actions={
        profile.isMe && (
          <Link href="/account" className="text-link text-sm">
            Edit your profile
          </Link>
        )
      }
    >
      {profile.sbus.length > 0 && (
        <Section title="SBUs">
          <ul className="flex flex-wrap gap-2" aria-label="SBUs">
            {profile.sbus.map((sbu) => (
              <li key={sbu.id}>
                <Badge kind="accent">{sbu.name}</Badge>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Recent work you can see">
        <ItemRows
          label="Recent work"
          rows={profile.recentWork}
          empty={profile.isMe ? "Nothing assigned to or reported by you." : "Nothing you can view."}
        />
      </Section>
      {profile.mayRemove && account.permissions.includes("users.manage") && (profile.title || profile.photo) && (
        <Section title="Moderation">
          <p className="text-sm text-muted">Removing an unsuitable title or photo is recorded in the audit log.</p>
          {profile.title && (
            <ActionForm action={removeProfileItemAction} submit="Remove title" kind="danger">
              {id}
              <input type="hidden" name="item" value="title" />
            </ActionForm>
          )}
          {profile.photo && (
            <ActionForm action={removeProfileItemAction} submit="Remove photo" kind="danger">
              {id}
              <input type="hidden" name="item" value="photo" />
            </ActionForm>
          )}
        </Section>
      )}
    </Page>
  );
}
