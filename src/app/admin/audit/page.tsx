import type { Metadata } from "next";

import { AuditLog } from "@/components/audit-log";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadAuditPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Audit log" };

type Params = Record<string, string | string[] | undefined>;

/** Every event in the organization, for people who may view the audit log (16.3, Phase 20 D8). */
export default async function AuditPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { actor } = await requirePageAccount();
  const { listing, filter, sbus, names } = await loadAuditPage(actor, { type: "organization" }, await searchParams);

  return (
    <Page title="Audit log" sidebar="admin">
      <p>
        Who did what, and when. Descriptions and comments are never recorded, and items you can&apos;t open
        are named only as such. Events can&apos;t be changed or removed.
      </p>
      <AuditLog
        base="/admin/audit"
        listing={listing}
        filter={filter}
        sbus={sbus}
        names={names}
        exportScope={{ scope: "organization" }}
      />
    </Page>
  );
}
