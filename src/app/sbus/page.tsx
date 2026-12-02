import { Building2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { ActionForm } from "@/components/action-form";
import { Empty, Field, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadSbusPage } from "@/http/page-data";

import { createSbuAction } from "./actions";

export const metadata: Metadata = { title: "SBUs" };

/** Every active person sees SBU names (Phase 4 D1). Organization admins create them (C1). */
export default async function SbusPage() {
  const { actor, account } = await requirePageAccount();
  const sbus = await loadSbusPage(actor);
  const manages = account.permissions.includes("sbus.manage");

  return (
    <Page title="SBUs" sidebar={manages ? "admin" : undefined} width="wide">
      {sbus.length === 0 ? (
        <Empty>No SBUs yet.</Empty>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sbus.map((sbu) => (
            <li key={sbu.id}>
              <Link
                href={`/sbus/${sbu.id}`}
                className="flex items-center gap-3 rounded-lg border border-line bg-raised px-4 py-3 font-medium hover:border-accent hover:bg-hover"
              >
                <Building2 aria-hidden size={18} className="shrink-0 text-accent" />
                {sbu.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {manages && (
        <Section title="New SBU">
          <ActionForm action={createSbuAction} submit="Create SBU">
            <Field label="Name" name="name" maxLength={100} />
          </ActionForm>
        </Section>
      )}
    </Page>
  );
}
