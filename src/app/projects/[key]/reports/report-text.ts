import type { ReportKind } from "@/modules/reports/reports";

/** Each report's name and what it answers (D5 to D12), in this product's own words. */
export const REPORT_TEXT: Record<ReportKind, { title: string; summary: string }> = {
  burndown: {
    title: "Sprint burndown",
    summary: "How much work is left in a sprint each day, against a straight line to zero.",
  },
  velocity: {
    title: "Velocity",
    summary: "What each of the last seven sprints committed to at its start and finished by its end.",
  },
  sprint: {
    title: "Sprint report",
    summary: "A sprint's finished, unfinished and removed items, with those added after it started.",
  },
  "cumulative-flow": {
    title: "Cumulative flow",
    summary: "How many items were in each status at the end of each day.",
  },
  "created-resolved": {
    title: "Created vs resolved",
    summary: "How many items were created and how many were finished each day.",
  },
  "control-chart": {
    title: "Control chart",
    summary: "How long items took from first starting work to being done.",
  },
};
