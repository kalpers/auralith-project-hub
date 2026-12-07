import Link from "next/link";

import { BurndownChart } from "@/components/charts/burndown-chart";
import { BarList, LineChart, PieChart } from "@/components/charts/charts";
import { formatValue } from "@/components/charts/chart-scale";
import { DateText, formatTime } from "@/components/dates";
import { Empty } from "@/components/fields";
import { ResultCell } from "@/components/search/results-list";
import { StatusLozenge } from "@/components/status-lozenge";
import { noteParts } from "@/modules/dashboards/dashboard-rules";
import type { GadgetView } from "@/modules/dashboards/gadgets";

/**
 * What one gadget shows (14.3, Phase 16 D19 to D24), worked out for the reader on the server. A
 * gadget the reader may not see says only why (D17).
 */
export function GadgetBody({ view, moreHref }: { view: GadgetView; moreHref: string | null }) {
  if (view.state === "refused") {
    return <p className="text-sm text-muted">{view.message}</p>;
  }
  switch (view.type) {
    case "text-note":
      return (
        <p className="text-sm break-words whitespace-pre-line">
          {noteParts(view.data.text).map((part, index) =>
            part.kind === "link" ? (
              <a key={index} href={part.href} rel="noopener noreferrer nofollow" className="text-link">
                {part.href}
              </a>
            ) : (
              <span key={index}>{part.text}</span>
            ),
          )}
        </p>
      );

    case "filter-results": {
      const { columns, rows, total, capped } = view.data;
      return (
        <>
          {rows.length === 0 ? (
            <Empty>No items you can view.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">{view.title}</caption>
                <thead>
                  <tr className="border-b border-line">
                    {columns.map((column) => (
                      <th key={column.id} scope="col" className="px-2 py-1 font-semibold whitespace-nowrap">
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((row) => (
                    <tr key={row.id}>
                      {columns.map((column) => (
                        <td key={column.id} className="px-2 py-1 align-top">
                          <ResultCell column={column.id} row={row} openHref={`/items/${row.key}`} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Footer href={view.href} title={view.title} text={`${capped ? "More than " : ""}${total} ${total === 1 ? "item" : "items"}`} />
        </>
      );
    }

    case "count-by-field": {
      const { slices, chart, fieldLabel, total } = view.data;
      const title = `Items by ${fieldLabel.toLowerCase()}`;
      return (
        <>
          {total === 0 ? (
            <Empty>No items you can view.</Empty>
          ) : chart === "pie" ? (
            <PieChart title={title} slices={slices} compact />
          ) : (
            <BarList title={title} slices={slices} compact />
          )}
          <Footer href={view.href} title={view.title} text={`${total} ${total === 1 ? "item" : "items"}`} />
        </>
      );
    }

    case "assigned-to-me": {
      const { rows, total } = view.data;
      return (
        <>
          {rows.length === 0 ? (
            <Empty>Nothing unresolved is assigned to you.</Empty>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {rows.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
                  <Link href={`/items/${row.key}`} className="text-link whitespace-nowrap">
                    {row.key}
                  </Link>
                  <span className="min-w-0 flex-1 break-words">{row.summary}</span>
                  <StatusLozenge name={row.statusName} category={row.statusCategory} />
                  <span className="text-xs text-muted">
                    {row.priorityName}
                    {row.dueDate && (
                      <>
                        , due <DateText value={row.dueDate} />
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Footer href={view.href} title={view.title} text={`${total} ${total === 1 ? "item" : "items"}`} />
        </>
      );
    }

    case "activity": {
      const { entries, more } = view.data;
      return (
        <>
          {entries.length === 0 ? (
            <Empty>No recent activity on items you can view.</Empty>
          ) : (
            <ol className="divide-y divide-line text-sm">
              {entries.map((entry) => (
                <li key={entry.id} className="py-1.5">
                  <span className="font-medium">{entry.actorName || "Someone"}</span> {entry.text} on{" "}
                  <Link href={`/items/${entry.key}`} className="text-link">
                    {entry.key}
                  </Link>{" "}
                  <span className="break-words">{entry.summary}</span>
                  <span className="block text-xs text-muted">
                    <time dateTime={entry.at.toISOString()}>{formatTime(entry.at)}</time>
                  </span>
                </li>
              ))}
            </ol>
          )}
          {more && moreHref && (
            <Link href={moreHref} scroll={false} className="mt-2 inline-block text-sm text-link">
              Show more<span className="sr-only"> activity</span>
            </Link>
          )}
          <Footer href={view.href} title={view.title} text="" />
        </>
      );
    }

    case "sprint-burndown": {
      const { sprintName, report, unit, estimateUnit } = view.data;
      const unitLabel = unit === "count" ? "Items" : estimateUnit === "hours" ? "Hours" : "Story points";
      return (
        <>
          {report && sprintName ? (
            <BurndownChart
              title={`${sprintName}: remaining ${unitLabel.toLowerCase()}`}
              report={report}
              unitLabel={unitLabel}
              compact
              note={`At the start: ${formatValue(report.start.remaining)} remaining of ${formatValue(report.start.scope)}.`}
            />
          ) : (
            <Empty>No active sprint.</Empty>
          )}
          <Footer href={view.href} title={view.title} text="" link="Open report" />
        </>
      );
    }

    case "created-vs-resolved": {
      const { rows, days } = view.data;
      return (
        <>
          <LineChart
            title={`Created and resolved over the last ${days} days`}
            labels={rows.map((row) => row.label)}
            labelHeader="Day"
            valueLabel="Items"
            compact
            series={[
              { key: "created", label: "Created", color: 0, values: rows.map((row) => row.created) },
              { key: "resolved", label: "Resolved", color: 1, values: rows.map((row) => row.resolved) },
            ]}
          />
          <Footer href={view.href} title={view.title} text="" />
        </>
      );
    }
  }
}

function Footer({ href, text, title, link }: { href: string; text: string; title: string; link?: string }) {
  const label = link ?? (href.startsWith("/search") ? "Open in search" : "Open");
  return (
    <p className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
      <span>{text}</span>
      <Link href={href} className="text-link">
        {label}
        <span className="sr-only">: {title}</span>
      </Link>
    </p>
  );
}
