import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { BurndownChart } from "@/components/charts/burndown-chart";
import { DotChart, GroupedBarChart, LineChart, StackedAreaChart } from "@/components/charts/charts";
import { formatValue, longDay } from "@/components/charts/chart-scale";
import { Empty, Notice, Section } from "@/components/fields";
import { LiveRefresh } from "@/components/live-refresh";
import { Page } from "@/components/signed-in-page";
import { StatusLozenge } from "@/components/status-lozenge";
import { requirePageAccount } from "@/http/current-actor";
import { loadReportPage, pageKey, type ReportChoices } from "@/http/page-data";
import { addDays, type ReportUnit } from "@/modules/reports/report-rules";
import { REPORT_KINDS, type ReportKind } from "@/modules/reports/reports";

import { REPORT_TEXT } from "../report-text";

type Query = Record<string, string | string[] | undefined>;

export async function generateMetadata({ params }: { params: Promise<{ report: string }> }): Promise<Metadata> {
  const { report } = await params;
  return { title: REPORT_TEXT[report as ReportKind]?.title ?? "Report" };
}

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

/** The report's choices from its address; anything malformed is left out, as if it weren't there. */
function choicesOf(query: Query): ReportChoices {
  const sprint = one(query.sprint);
  const types = query.type === undefined ? [] : Array.isArray(query.type) ? query.type : [query.type];
  return {
    sprintId: sprint && z.uuid().safeParse(sprint).success ? sprint : undefined,
    unit: one(query.unit) === "count" ? "count" : "estimate",
    from: one(query.from)?.slice(0, 10) ?? "",
    to: one(query.to)?.slice(0, 10) ?? "",
    typeIds: types.filter((id) => z.uuid().safeParse(id).success).slice(0, 50),
    cumulative: one(query.cumulative) === "on",
  };
}

const unitName = (unit: ReportUnit, estimateUnit: string) =>
  unit === "count" ? "Items" : estimateUnit === "hours" ? "Hours" : "Story points";

const CATEGORY_NOTE = "Statuses are counted by their category as currently set in the workflow.";

/**
 * One report (14.1, Phase 16 D5 to D13). Its choices live in the address, chosen with a plain form,
 * and it reads itself again at most every 10 seconds while items in the project change (C3).
 */
export default async function ReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string; report: string }>;
  searchParams: Promise<Query>;
}) {
  const { actor } = await requirePageAccount();
  const { key, report } = await params;
  if (!(REPORT_KINDS as readonly string[]).includes(report)) notFound();
  const choices = choicesOf(await searchParams);
  const view = await loadReportPage(actor, pageKey(key), report, choices);
  const { project } = view.data;
  const base = `/projects/${project.key}/reports`;
  const unitLabel = unitName(choices.unit, project.estimateUnit);

  return (
    <Page
      title={REPORT_TEXT[view.kind].title}
      width="wide"
      before={
        <Link href={base} className="mb-2 inline-block text-sm text-link">
          All reports
        </Link>
      }
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: project.mayAdminister,
          board: project.template !== "basic",
        },
      }}
    >
      <LiveRefresh topic={{ project: project.id }} minInterval={10_000} />
      <p className="mb-4 text-sm text-muted">{REPORT_TEXT[view.kind].summary} Only items you can see are counted.</p>

      {view.kind === "burndown" && (
        <>
          <SprintForm action={`${base}/burndown`} sprints={view.data.sprints} chosen={view.data.sprint?.id} unit={choices.unit} estimateUnit={project.estimateUnit} />
          {view.data.report && view.data.sprint ? (
            <BurndownView title={`${view.data.sprint.name}: remaining ${unitLabel.toLowerCase()}`} report={view.data.report} unitLabel={unitLabel} />
          ) : (
            <Empty>No sprint has started yet.</Empty>
          )}
        </>
      )}

      {view.kind === "velocity" && (
        <>
          <UnitForm action={`${base}/velocity`} unit={choices.unit} estimateUnit={project.estimateUnit} />
          {view.data.rows.length === 0 ? (
            <Empty>No sprint has been completed yet.</Empty>
          ) : (
            <>
              <p className="mb-3 text-sm">
                Average completed: <strong data-testid="velocity-average">{formatValue(view.data.average)}</strong> {unitLabel.toLowerCase()} per
                sprint, over the last {view.data.rows.length}.
              </p>
              <GroupedBarChart
                title={`Velocity in ${unitLabel.toLowerCase()}`}
                categories={view.data.rows.map((row) => row.name)}
                valueLabel={unitLabel}
                series={[
                  { key: "committed", label: "Committed", color: 0, values: view.data.rows.map((row) => row.committed) },
                  { key: "completed", label: "Completed", color: 1, values: view.data.rows.map((row) => row.completed) },
                ]}
                note={CATEGORY_NOTE}
              />
            </>
          )}
        </>
      )}

      {view.kind === "sprint" && (
        <>
          <SprintForm action={`${base}/sprint`} sprints={view.data.sprints} chosen={view.data.sprint?.id} unit={choices.unit} estimateUnit={project.estimateUnit} />
          {view.data.sprint && view.data.report && view.data.burndown ? (
            <>
              <p className="text-sm">
                {longDay(view.data.sprint.startDate ?? "")} to {longDay(view.data.sprint.endDate ?? "")}
                {view.data.sprint.state === "active" ? ", still running." : "."}
              </p>
              {view.data.sprint.goal && <p className="mt-1 text-sm whitespace-pre-line break-words">Goal: {view.data.sprint.goal}</p>}
              <div className="mt-4">
                <BurndownView title={`${view.data.sprint.name}: remaining ${unitLabel.toLowerCase()}`} report={view.data.burndown} unitLabel={unitLabel} />
              </div>
              <ItemTable title="Completed" rows={view.data.report.completed} unitLabel={unitLabel} empty="Nothing was completed." />
              <ItemTable title="Not completed" rows={view.data.report.notCompleted} unitLabel={unitLabel} empty="Everything was completed." />
              <ItemTable title="Removed from the sprint" rows={view.data.report.removed} unitLabel={unitLabel} empty="Nothing was removed." />
            </>
          ) : (
            <Empty>No sprint has started yet.</Empty>
          )}
        </>
      )}

      {view.kind === "cumulative-flow" && (
        <>
          <RangeForm action={`${base}/cumulative-flow`} range={view.data.range} types={view.data.types} chosen={view.data.chosenTypes} />
          <StackedAreaChart
            title="Items in each status at the end of each day"
            labels={view.data.points.map((point) => point.day)}
            bands={view.data.bands.map((band, index) => ({
              key: band.key,
              label: band.label,
              color: view.data.byCategory ? band.category : index,
            }))}
            rows={view.data.points.map((point) => point.counts)}
            valueLabel="Items"
            note={
              view.data.byCategory
                ? `This workflow has more statuses than the chart has colors, so they are shown by category. ${CATEGORY_NOTE}`
                : CATEGORY_NOTE
            }
          />
        </>
      )}

      {view.kind === "created-resolved" && (
        <>
          <RangeForm action={`${base}/created-resolved`} range={view.data.range} types={view.data.types} chosen={view.data.chosenTypes} cumulative={view.data.cumulative} />
          <LineChart
            title={`Items created and resolved ${view.data.weekly ? "per week" : "per day"}${view.data.cumulative ? ", added up" : ""}`}
            labels={view.data.rows.map((row) => row.label)}
            labelHeader={view.data.weekly ? "Week from" : "Day"}
            valueLabel="Items"
            series={[
              { key: "created", label: "Created", color: 0, values: view.data.rows.map((row) => row.created) },
              { key: "resolved", label: "Resolved", color: 1, values: view.data.rows.map((row) => row.resolved) },
            ]}
            note={`Resolved means moved into a Done status; an item reopened and finished again counts again. ${CATEGORY_NOTE}`}
          />
        </>
      )}

      {view.kind === "control-chart" && (
        <>
          <RangeForm action={`${base}/control-chart`} range={view.data.range} types={view.data.types} chosen={view.data.chosenTypes} />
          <dl className="mb-3 flex flex-wrap gap-x-8 gap-y-1 text-sm">
            <div>
              <dt className="inline text-muted">Items: </dt>
              <dd className="inline font-semibold">{view.data.points.length}</dd>
            </div>
            <div>
              <dt className="inline text-muted">Median: </dt>
              <dd className="inline font-semibold">{view.data.median === null ? "–" : `${formatValue(view.data.median)} days`}</dd>
            </div>
            <div>
              <dt className="inline text-muted">Average: </dt>
              <dd className="inline font-semibold">{view.data.average === null ? "–" : `${formatValue(view.data.average)} days`}</dd>
            </div>
          </dl>
          <DotChart
            title="Days from starting work to done, per item"
            range={view.data.range}
            valueLabel="Days"
            dots={view.data.points.map((point) => ({
              key: point.itemId,
              label: `${point.key} ${point.summary}`,
              position: point.position,
              value: point.days,
              rolling: point.rolling,
              day: point.day,
            }))}
            note={
              <>
                Measured from first entering an In progress status to last entering a Done one. The dashed line is the
                average of each item and the four before it.
                {view.data.skipped > 0 &&
                  ` ${view.data.skipped} ${view.data.skipped === 1 ? "item went" : "items went"} straight to Done without starting and ${view.data.skipped === 1 ? "is" : "are"} left out.`}{" "}
                {CATEGORY_NOTE}
              </>
            }
          />
        </>
      )}
    </Page>
  );
}

function BurndownView({
  title,
  report,
  unitLabel,
}: {
  title: string;
  report: NonNullable<Extract<Awaited<ReturnType<typeof loadReportPage>>, { kind: "burndown" }>["data"]["report"]>;
  unitLabel: string;
}) {
  const latest = report.points.findLast((point) => point.remaining !== null);
  return (
    <>
      <BurndownChart
        title={title}
        report={report}
        unitLabel={unitLabel}
        note={
          <>
            At the start: {formatValue(report.start.remaining)} remaining of {formatValue(report.start.scope)}.
            {latest && ` Latest: ${formatValue(latest.remaining)} remaining.`}
            {report.unit === "estimate" &&
              report.missingEstimates > 0 &&
              ` ${report.missingEstimates} ${report.missingEstimates === 1 ? "item has" : "items have"} no estimate and ${report.missingEstimates === 1 ? "counts" : "count"} as 0.`}{" "}
            {CATEGORY_NOTE}
          </>
        }
      />
      {report.changes.length > 0 && (
        <div className="mt-4">
          <h2 className="mb-2 text-base font-semibold">Scope changes after the start</h2>
          <ul className="space-y-1 text-sm">
            {report.changes.map((change, index) => (
              <li key={`${change.itemId}-${index}`}>
                {longDay(change.day)}:{" "}
                <Link href={`/items/${change.key}`} className="text-link">
                  {change.key}
                </Link>{" "}
                {change.kind === "added" ? "added" : "removed"} ({formatValue(change.amount)} {unitLabel.toLowerCase()})
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

type Row = {
  itemId: string;
  key: string;
  summary: string;
  statusName: string;
  statusCategory: "todo" | "in_progress" | "done";
  added: boolean;
  estimate: number | null;
};

function ItemTable({ title, rows, unitLabel, empty }: { title: string; rows: Row[]; unitLabel: string; empty: string }) {
  return (
    <Section title={`${title} (${rows.length})`}>
      {rows.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{title}</caption>
            <thead className="bg-sidebar">
              <tr>
                <th scope="col" className="px-3 py-1.5">Key</th>
                <th scope="col" className="px-3 py-1.5">Summary</th>
                <th scope="col" className="px-3 py-1.5">Status</th>
                <th scope="col" className="px-3 py-1.5">{unitLabel === "Items" ? "Estimate" : unitLabel}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.itemId}>
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    <Link href={`/items/${row.key}`} className="text-link">
                      {row.key}
                    </Link>
                    {row.added && <span className="ml-1 text-xs text-muted">(added)</span>}
                  </td>
                  <td className="px-3 py-1.5 break-words">{row.summary}</td>
                  <td className="px-3 py-1.5">
                    <StatusLozenge name={row.statusName} category={row.statusCategory} />
                  </td>
                  <td className="px-3 py-1.5 tabular-nums">{formatValue(row.estimate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

const fieldClass = "mt-1 block rounded-md border border-control bg-canvas px-2 py-1.5 text-sm";

function UnitChoice({ unit, estimateUnit }: { unit: ReportUnit; estimateUnit: string }) {
  return (
    <fieldset className="flex flex-wrap items-center gap-3 text-sm">
      <legend className="sr-only">Measure</legend>
      <label className="flex items-center gap-1.5">
        <input type="radio" name="unit" value="estimate" defaultChecked={unit === "estimate"} />
        {estimateUnit === "hours" ? "Hours" : "Story points"}
      </label>
      <label className="flex items-center gap-1.5">
        <input type="radio" name="unit" value="count" defaultChecked={unit === "count"} />
        Item count
      </label>
    </fieldset>
  );
}

function ShowButton() {
  return (
    <button type="submit" className="min-h-9 rounded-md border border-control px-3 text-sm font-medium hover:bg-hover">
      Show
    </button>
  );
}

function UnitForm({ action, unit, estimateUnit }: { action: string; unit: ReportUnit; estimateUnit: string }) {
  return (
    <form action={action} className="mb-5 flex flex-wrap items-end gap-4">
      <UnitChoice unit={unit} estimateUnit={estimateUnit} />
      <ShowButton />
    </form>
  );
}

function SprintForm({
  action,
  sprints,
  chosen,
  unit,
  estimateUnit,
}: {
  action: string;
  sprints: { id: string; name: string; state: string }[];
  chosen: string | undefined;
  unit: ReportUnit;
  estimateUnit: string;
}) {
  if (sprints.length === 0) return null;
  return (
    <form action={action} className="mb-5 flex flex-wrap items-end gap-4">
      <label className="text-sm font-medium">
        Sprint
        <select name="sprint" defaultValue={chosen} className={fieldClass}>
          {sprints.map((sprint) => (
            <option key={sprint.id} value={sprint.id}>
              {sprint.name}
              {sprint.state === "active" ? " (active)" : ""}
            </option>
          ))}
        </select>
      </label>
      <UnitChoice unit={unit} estimateUnit={estimateUnit} />
      <ShowButton />
    </form>
  );
}

function RangeForm({
  action,
  range,
  types,
  chosen,
  cumulative,
}: {
  action: string;
  range: { from: string; to: string; refused: boolean };
  types: { id: string; name: string }[];
  chosen: string[];
  cumulative?: boolean;
}) {
  return (
    <>
      {range.refused && (
        <Notice kind="warning">A range runs forward and covers at most 365 days. Showing the last 30 days instead.</Notice>
      )}
      <form action={action} className="mb-5 flex flex-wrap items-end gap-4">
        <label className="text-sm font-medium">
          From
          <input type="date" name="from" defaultValue={range.from} className={fieldClass} />
        </label>
        <label className="text-sm font-medium">
          To
          <input type="date" name="to" defaultValue={range.to} max={addDays(range.to, 0)} className={fieldClass} />
        </label>
        {types.length > 1 && (
          <fieldset className="text-sm">
            <legend className="font-medium">Item types (all when none are chosen)</legend>
            <div className="mt-1 flex flex-wrap gap-3">
              {types.map((type) => (
                <label key={type.id} className="flex items-center gap-1.5">
                  <input type="checkbox" name="type" value={type.id} defaultChecked={chosen.includes(type.id)} />
                  {type.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {cumulative !== undefined && (
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" name="cumulative" value="on" defaultChecked={cumulative} />
            Cumulative
          </label>
        )}
        <ShowButton />
      </form>
    </>
  );
}
