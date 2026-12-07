import { Share2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { ActionForm } from "@/components/action-form";
import { DateText } from "@/components/dates";
import { Badge, Empty, Field, List, Section, Select, TextArea } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadDashboardsPage } from "@/http/page-data";
import { MAX_DASHBOARD_DESCRIPTION, MAX_DASHBOARD_NAME } from "@/modules/dashboards/dashboard-rules";

import { createDashboardAction } from "./actions";

export const metadata: Metadata = { title: "Dashboards" };

const gadgetCount = (count: number) => `${count} ${count === 1 ? "gadget" : "gadgets"}`;

/** My dashboards and those shared with me (14.2, Phase 16 D16). Each gadget runs under the reader's own access. */
export default async function DashboardsPage() {
  const { actor } = await requirePageAccount();
  const { mine, shared, limit } = await loadDashboardsPage(actor);

  return (
    <Page title="Dashboards">
      <p className="text-sm text-muted">
        A dashboard gathers gadgets from any projects you work in. Everyone who opens one sees only the items they can
        view.
      </p>
      <Section title="My dashboards">
        {mine.length === 0 ? (
          <Empty>No dashboards yet. Create one below.</Empty>
        ) : (
          <List label="My dashboards">
            {mine.map((dashboard) => (
              <li key={dashboard.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <span className="flex min-w-0 items-center gap-2">
                  <Link href={`/dashboards/${dashboard.id}`} className="truncate font-medium text-link">
                    {dashboard.name}
                  </Link>
                  {dashboard.shared && (
                    <Badge kind="info">
                      <Share2 aria-hidden size={12} className="mr-1" />
                      Shared
                    </Badge>
                  )}
                </span>
                <span className="flex flex-wrap items-center gap-3 text-sm text-muted">
                  <span>{gadgetCount(dashboard.gadgets)}</span>
                  <span>
                    Changed <DateText value={dashboard.updatedAt} />
                  </span>
                </span>
              </li>
            ))}
          </List>
        )}
      </Section>
      <Section title="Shared with me">
        {shared.length === 0 ? (
          <Empty>Nobody has shared a dashboard with you.</Empty>
        ) : (
          <List label="Shared with me">
            {shared.map((dashboard) => (
              <li key={dashboard.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <Link href={`/dashboards/${dashboard.id}`} className="truncate font-medium text-link">
                  {dashboard.name}
                </Link>
                <span className="flex flex-wrap items-center gap-3 text-sm text-muted">
                  <span>{gadgetCount(dashboard.gadgets)}</span>
                  <span>By {dashboard.ownerName}</span>
                </span>
              </li>
            ))}
          </List>
        )}
      </Section>
      <Section title="Create a dashboard">
        {mine.length >= limit ? (
          <p className="text-sm text-muted">You have {limit} dashboards, the most one person can have. Delete one to make another.</p>
        ) : (
          <ActionForm action={createDashboardAction} submit="Create dashboard">
            <Field label="Name" name="name" maxLength={MAX_DASHBOARD_NAME} />
            <TextArea label="Description (optional)" name="description" maxLength={MAX_DASHBOARD_DESCRIPTION} rows={2} />
            <Select label="Columns" name="layout" defaultValue="2">
              <option value="1">One column</option>
              <option value="2">Two columns</option>
              <option value="3">Three columns</option>
            </Select>
          </ActionForm>
        )}
      </Section>
    </Page>
  );
}
