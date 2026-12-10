import type { Metadata } from "next";
import Link from "next/link";

import { AuditLog } from "@/components/audit-log";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadAuditPage, loadSbuPage, pageId } from "@/http/page-data";

export const metadata: Metadata = { title: "SBU audit log" };

type Params = Record<string, string | string[] | undefined>;

/** One SBU's events, for its admins (16.3, Phase 20 D8). */
export default async function SbuAuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ sbuId: string }>;
  searchParams: Promise<Params>;
}) {
  const { actor } = await requirePageAccount();
  const sbuId = pageId((await params).sbuId);
  const { listing, filter, names } = await loadAuditPage(actor, { type: "sbu", sbuId }, await searchParams);
  const { sbu } = await loadSbuPage(actor, sbuId);

  return (
    <Page title={`Audit log: ${sbu.name}`}>
      <Link href={`/sbus/${sbuId}`}>{sbu.name}</Link>
      <p>
        What happened in this SBU, its groups and its projects. Descriptions and comments are never
        recorded, and items you can&apos;t open are named only as such. Events can&apos;t be changed or removed.
      </p>
      <AuditLog
        base={`/sbus/${sbuId}/audit`}
        listing={listing}
        filter={filter}
        names={names}
        exportScope={{ scope: "sbu", sbuId }}
      />
    </Page>
  );
}
