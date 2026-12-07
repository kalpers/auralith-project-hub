/** Scales and labels for the shared charts (Phase 16 D1 to D4). No React, so it is unit tested. */

/** A rounded top for the value axis and up to five evenly spaced ticks from 0. */
export function niceTicks(max: number, count = 4): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0, 1];
  const rough = max / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= rough)!;
  const ticks: number[] = [];
  for (let value = 0; value < max + step / 2; value += step) ticks.push(Math.round(value * 1000) / 1000);
  if (ticks[ticks.length - 1] < max) ticks.push(Math.round((ticks[ticks.length - 1] + step) * 1000) / 1000);
  return ticks;
}

/** Which of many category labels to print under the axis, so they don't overlap: first, last and evenly between. */
export function labelIndexes(count: number, room: number): number[] {
  if (count <= 0) return [];
  const most = Math.max(2, Math.floor(room));
  if (count <= most) return Array.from({ length: count }, (_, index) => index);
  const step = (count - 1) / (most - 1);
  return [...new Set(Array.from({ length: most }, (_, index) => Math.round(index * step)))];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 6" for a `YYYY-MM-DD` day; anything else as it is. */
export function shortDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  return `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}`;
}

/** "Dec 6, 2026", for tables and tooltips. */
export function longDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  return `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
}

/** A number as shown in charts: whole numbers plain, others to two decimals at most. */
export function formatValue(value: number | null): string {
  if (value === null) return "–";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

/** Arc paths for a pie, clockwise from the top. Empty for no total. */
export function pieArcs(values: readonly number[], radius: number, center: number): string[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map(() => "");
  let angle = -Math.PI / 2;
  return values.map((value) => {
    const share = value / total;
    if (share >= 0.9999) {
      return `M ${center} ${center - radius} A ${radius} ${radius} 0 1 1 ${center - 0.01} ${center - radius} Z`;
    }
    const start = angle;
    angle += share * Math.PI * 2;
    const large = share > 0.5 ? 1 : 0;
    const x1 = center + radius * Math.cos(start);
    const y1 = center + radius * Math.sin(start);
    const x2 = center + radius * Math.cos(angle);
    const y2 = center + radius * Math.sin(angle);
    return `M ${center} ${center} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
  });
}

/** Tailwind classes per chart series, in the fixed order (D2). Written out so they are built. */
export const SERIES_STROKE = [
  "stroke-chart-1",
  "stroke-chart-2",
  "stroke-chart-3",
  "stroke-chart-4",
  "stroke-chart-5",
  "stroke-chart-6",
  "stroke-chart-7",
  "stroke-chart-8",
] as const;
export const SERIES_FILL = [
  "fill-chart-1",
  "fill-chart-2",
  "fill-chart-3",
  "fill-chart-4",
  "fill-chart-5",
  "fill-chart-6",
  "fill-chart-7",
  "fill-chart-8",
] as const;
export const SERIES_BG = ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4", "bg-chart-5", "bg-chart-6", "bg-chart-7", "bg-chart-8"] as const;

/** Status categories keep the lozenge tokens (Phase 6 D19), so charts match the screens. */
export const CATEGORY_STROKE = { todo: "stroke-muted", in_progress: "stroke-info", done: "stroke-success" } as const;
export const CATEGORY_FILL = { todo: "fill-muted", in_progress: "fill-info", done: "fill-success" } as const;
export const CATEGORY_BG = { todo: "bg-muted", in_progress: "bg-info", done: "bg-success" } as const;

/** Dashes per series, so lines differ without color (D3). */
export const DASHES = ["", "6 4", "2 3", "10 3 2 3", "", "6 4", "2 3", "10 3 2 3"] as const;

export type SeriesColor = number | "todo" | "in_progress" | "done" | "guide";

export function strokeClass(color: SeriesColor): string {
  if (typeof color === "number") return SERIES_STROKE[color % SERIES_STROKE.length];
  if (color === "guide") return "stroke-control";
  return CATEGORY_STROKE[color];
}

export function fillClass(color: SeriesColor): string {
  if (typeof color === "number") return SERIES_FILL[color % SERIES_FILL.length];
  if (color === "guide") return "fill-control";
  return CATEGORY_FILL[color];
}

export function bgClass(color: SeriesColor): string {
  if (typeof color === "number") return SERIES_BG[color % SERIES_BG.length];
  if (color === "guide") return "bg-control";
  return CATEGORY_BG[color];
}
