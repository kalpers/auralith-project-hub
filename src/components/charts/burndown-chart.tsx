import type { ReactNode } from "react";

import type { Burndown } from "@/modules/reports/report-rules";
import { daysBetween } from "@/modules/reports/report-rules";

import { LineChart } from "./charts";

/**
 * A sprint's remaining work as a step line, against a straight guideline from the start to zero on
 * the last day (D7). The report and the dashboard gadget (D23) draw it the same way.
 */
export function BurndownChart({
  title,
  report,
  unitLabel,
  note,
  compact = false,
}: {
  title: string;
  report: Pick<Burndown, "points" | "guide">;
  unitLabel: string;
  note?: ReactNode;
  compact?: boolean;
}) {
  const days = report.points.map((point) => point.day);
  const guideDays = daysBetween(report.guide.from, report.guide.to);
  const guide = days.map((day) => {
    const index = guideDays.indexOf(day);
    if (index < 0) return null;
    return guideDays.length <= 1 ? 0 : report.guide.value * (1 - index / (guideDays.length - 1));
  });
  return (
    <LineChart
      title={title}
      labels={days}
      valueLabel={unitLabel}
      compact={compact}
      series={[
        { key: "remaining", label: "Remaining", color: 0, step: true, values: report.points.map((point) => point.remaining) },
        { key: "guide", label: "Guideline", color: "guide", dash: "6 4", values: guide },
      ]}
      note={note}
    />
  );
}
