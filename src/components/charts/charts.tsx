"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  bgClass,
  DASHES,
  fillClass,
  formatValue,
  labelIndexes,
  longDay,
  niceTicks,
  pieArcs,
  shortDay,
  strokeClass,
  type SeriesColor,
} from "./chart-scale";

/**
 * The shared chart style (14.5, Phase 16 D1 to D3): our own SVG, theme tokens only, light and dark
 * from the same tokens. Every chart has a title, a legend for two or more series, axis labels, a
 * tooltip on hover and keyboard focus, and "Show as table" with the same numbers. Lines are 2 px and
 * differ by dash as well as color. One value axis only.
 */

const MARGIN = { top: 12, right: 14, bottom: 30, left: 44 };

function useWidth(fallback = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export type TableData = { headers: string[]; rows: (string | number | null)[][] };

function DataTable({ title, table }: { title: string; table: TableData }) {
  return (
    // Focusable, so a keyboard can scroll a long table (WCAG 2.1.1).
    <div tabIndex={0} role="region" aria-label={`${title}, as a table`} className="max-h-96 overflow-auto rounded-md border border-line">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{title}</caption>
        <thead className="sticky top-0 bg-sidebar">
          <tr>
            {table.headers.map((header) => (
              <th key={header} scope="col" className="px-3 py-1.5 font-semibold">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {table.rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, column) =>
                column === 0 ? (
                  <th key={column} scope="row" className="px-3 py-1 font-normal">
                    {cell ?? "–"}
                  </th>
                ) : (
                  <td key={column} className="px-3 py-1 tabular-nums">
                    {typeof cell === "number" ? formatValue(cell) : (cell ?? "–")}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type LegendEntry = { key: string; label: string; color: SeriesColor; dash?: string; shape?: "line" | "box" };

function Legend({ entries }: { entries: LegendEntry[] }) {
  if (entries.length < 2) return null;
  return (
    <ul aria-label="Legend" className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {entries.map((entry) => (
        <li key={entry.key} className="flex items-center gap-1.5">
          {entry.shape === "box" ? (
            <span aria-hidden className={`inline-block size-3 rounded-sm ${bgClass(entry.color)}`} />
          ) : (
            <svg aria-hidden width="22" height="8" className="overflow-visible">
              <line
                x1="0"
                y1="4"
                x2="22"
                y2="4"
                strokeWidth="2"
                strokeDasharray={entry.dash || undefined}
                className={strokeClass(entry.color)}
              />
            </svg>
          )}
          <span className="text-fg">{entry.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** Title, legend, the "Show as table" switch, and the chart or its table. */
export function ChartFrame({
  title,
  legend = [],
  table,
  note,
  children,
  compact = false,
}: {
  title: string;
  legend?: LegendEntry[];
  table: TableData;
  note?: ReactNode;
  children: ReactNode;
  compact?: boolean;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className="min-w-0">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <figcaption className={compact ? "sr-only" : "text-base font-semibold"}>{title}</figcaption>
        <button
          type="button"
          aria-pressed={asTable}
          onClick={() => setAsTable((value) => !value)}
          className="min-h-8 rounded-md border border-control px-2.5 text-xs font-medium hover:bg-hover"
        >
          {asTable ? "Show as chart" : "Show as table"}
          {compact && <span className="sr-only">: {title}</span>}
        </button>
      </div>
      {!asTable && <Legend entries={legend} />}
      {asTable ? <DataTable title={title} table={table} /> : children}
      {note && <p className="mt-2 text-xs text-muted">{note}</p>}
    </figure>
  );
}

/** Moves a highlighted point with the arrow keys, Home and End, and the mouse. */
function useCursor(count: number) {
  const [active, setActive] = useState<number | null>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    if (count === 0) return;
    const keys: Record<string, (current: number) => number> = {
      ArrowRight: (current) => Math.min(count - 1, current + 1),
      ArrowLeft: (current) => Math.max(0, current - 1),
      Home: () => 0,
      End: () => count - 1,
    };
    const move = keys[event.key];
    if (!move) return;
    event.preventDefault();
    setActive((current) => move(current ?? (event.key === "ArrowLeft" ? count : -1)));
  };
  return { active, setActive, onKeyDown };
}

function ValueAxis({ ticks, y, width, label }: { ticks: number[]; y: (value: number) => number; width: number; label: string }) {
  return (
    <g>
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(tick)} y2={y(tick)} className="stroke-line" strokeWidth="1" />
          <text x={MARGIN.left - 6} y={y(tick)} dy="0.32em" textAnchor="end" className="fill-muted text-[11px] tabular-nums">
            {formatValue(tick)}
          </text>
        </g>
      ))}
      <text
        transform={`translate(11 ${MARGIN.top + (y(0) - MARGIN.top) / 2}) rotate(-90)`}
        textAnchor="middle"
        className="fill-muted text-[11px]"
      >
        {label}
      </text>
    </g>
  );
}

function CategoryAxis({
  labels,
  x,
  bottom,
  width,
  format,
}: {
  labels: string[];
  x: (index: number) => number;
  bottom: number;
  width: number;
  format: (label: string) => string;
}) {
  const shown = labelIndexes(labels.length, (width - MARGIN.left - MARGIN.right) / 70);
  return (
    <g>
      <line x1={MARGIN.left} x2={width - MARGIN.right} y1={bottom} y2={bottom} className="stroke-control" strokeWidth="1" />
      {shown.map((index) => (
        <text
          key={index}
          x={x(index)}
          y={bottom + 16}
          textAnchor={index === 0 && shown.length > 1 ? "start" : index === labels.length - 1 && shown.length > 1 ? "end" : "middle"}
          className="fill-muted text-[11px]"
        >
          {format(labels[index])}
        </text>
      ))}
    </g>
  );
}

function Tooltip({ lines, left, width }: { lines: string[]; left: number; width: number }) {
  const flip = left > width * 0.6;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-1 z-10 max-w-60 rounded-md border border-line bg-raised px-2.5 py-1.5 text-xs shadow-md"
      style={flip ? { right: Math.max(0, width - left + 8) } : { left: left + 8 }}
    >
      {lines.map((line, index) => (
        <p key={index} className={index === 0 ? "font-semibold" : "tabular-nums"}>
          {line}
        </p>
      ))}
    </div>
  );
}

export type LineSeries = { key: string; label: string; color: SeriesColor; values: (number | null)[]; step?: boolean; dash?: string };

/**
 * Lines over days or other categories (burndown, created vs resolved). Gaps where a value is null.
 */
export function LineChart({
  title,
  labels,
  series,
  valueLabel,
  labelHeader = "Day",
  format = shortDay,
  longFormat = longDay,
  height = 240,
  compact = false,
  note,
}: {
  title: string;
  labels: string[];
  series: LineSeries[];
  valueLabel: string;
  labelHeader?: string;
  format?: (label: string) => string;
  longFormat?: (label: string) => string;
  height?: number;
  compact?: boolean;
  note?: ReactNode;
}) {
  const { ref, width } = useWidth();
  const cursor = useCursor(labels.length);
  const describedBy = useId();
  const max = Math.max(0, ...series.flatMap((s) => s.values.filter((v): v is number => v !== null)));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const bottom = height - MARGIN.bottom;
  const plotWidth = width - MARGIN.left - MARGIN.right;
  const x = (index: number) => MARGIN.left + (labels.length <= 1 ? plotWidth / 2 : (index / (labels.length - 1)) * plotWidth);
  const y = (value: number) => bottom - (value / top) * (bottom - MARGIN.top);
  const dashed = series.map((s, index) => s.dash ?? DASHES[index]);

  const path = (s: LineSeries) => {
    let d = "";
    let previous: { x: number; y: number } | null = null;
    s.values.forEach((value, index) => {
      if (value === null) {
        previous = null;
        return;
      }
      const point = { x: x(index), y: y(value) };
      if (!previous) d += `M ${point.x} ${point.y} `;
      else if (s.step) d += `H ${point.x} V ${point.y} `;
      else d += `L ${point.x} ${point.y} `;
      previous = point;
    });
    return d;
  };
  const active = cursor.active;
  const lines =
    active === null
      ? []
      : [longFormat(labels[active]), ...series.map((s) => `${s.label}: ${formatValue(s.values[active] ?? null)}`)];

  return (
    <ChartFrame
      title={title}
      compact={compact}
      note={note}
      legend={series.map((s, index) => ({ key: s.key, label: s.label, color: s.color, dash: dashed[index] }))}
      table={{
        headers: [labelHeader, ...series.map((s) => s.label)],
        rows: labels.map((label, index) => [longFormat(label), ...series.map((s) => s.values[index] ?? null)]),
      }}
    >
      <div ref={ref} className="relative">
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${title}. Use the arrow keys to read each point, or show it as a table.`}
          aria-describedby={describedBy}
          tabIndex={0}
          onKeyDown={cursor.onKeyDown}
          onBlur={() => cursor.setActive(null)}
          onMouseLeave={() => cursor.setActive(null)}
          onMouseMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const ratio = (event.clientX - box.left - MARGIN.left) / plotWidth;
            cursor.setActive(Math.min(labels.length - 1, Math.max(0, Math.round(ratio * (labels.length - 1)))));
          }}
          className="block max-w-full rounded-md"
        >
          <ValueAxis ticks={ticks} y={y} width={width} label={valueLabel} />
          <CategoryAxis labels={labels} x={x} bottom={bottom} width={width} format={format} />
          {series.map((s, index) => (
            <path
              key={s.key}
              d={path(s)}
              fill="none"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeDasharray={dashed[index] || undefined}
              className={strokeClass(s.color)}
            />
          ))}
          {series.map((s) =>
            s.values.map((value, index) =>
              value !== null && (labels.length <= 31 || index === active) ? (
                <circle key={`${s.key}-${index}`} cx={x(index)} cy={y(value)} r={index === active ? 4.5 : 2.5} strokeWidth="2" className={`${fillClass(s.color)} stroke-canvas`} />
              ) : null,
            ),
          )}
          {active !== null && <line x1={x(active)} x2={x(active)} y1={MARGIN.top} y2={bottom} className="stroke-control" strokeWidth="1" />}
        </svg>
        {active !== null && <Tooltip lines={lines} left={x(active)} width={width} />}
        <p id={describedBy} aria-live="polite" className="sr-only">
          {lines.join(". ")}
        </p>
      </div>
    </ChartFrame>
  );
}

export type AreaBand = { key: string; label: string; color: SeriesColor };

/** Stacked areas over days (cumulative flow), the first band on top. */
export function StackedAreaChart({
  title,
  labels,
  bands,
  rows,
  valueLabel,
  note,
}: {
  title: string;
  labels: string[];
  bands: AreaBand[];
  rows: Record<string, number>[];
  valueLabel: string;
  note?: ReactNode;
}) {
  const { ref, width } = useWidth();
  const cursor = useCursor(labels.length);
  const describedBy = useId();
  const height = 260;
  const totals = rows.map((row) => bands.reduce((sum, band) => sum + (row[band.key] ?? 0), 0));
  const ticks = niceTicks(Math.max(0, ...totals));
  const top = ticks[ticks.length - 1];
  const bottom = height - MARGIN.bottom;
  const plotWidth = width - MARGIN.left - MARGIN.right;
  const x = (index: number) => MARGIN.left + (labels.length <= 1 ? plotWidth / 2 : (index / (labels.length - 1)) * plotWidth);
  const y = (value: number) => bottom - (value / top) * (bottom - MARGIN.top);
  // The last band sits at the bottom, so the first is on top as in the legend.
  const stacked = [...bands].reverse();
  const below = (bandIndex: number, row: Record<string, number>) =>
    stacked.slice(0, bandIndex).reduce((sum, band) => sum + (row[band.key] ?? 0), 0);
  const areaPath = (bandIndex: number) => {
    if (rows.length === 0) return "";
    const band = stacked[bandIndex];
    const upper = rows.map((row, index) => `${x(index)} ${y(below(bandIndex, row) + (row[band.key] ?? 0))}`);
    const lower = rows.map((row, index) => `${x(index)} ${y(below(bandIndex, row))}`).reverse();
    return `M ${upper.join(" L ")} L ${lower.join(" L ")} Z`;
  };
  const active = cursor.active;
  const lines =
    active === null || !rows[active]
      ? []
      : [longDay(labels[active]), ...bands.map((band) => `${band.label}: ${rows[active][band.key] ?? 0}`)];
  return (
    <ChartFrame
      title={title}
      note={note}
      legend={bands.map((band) => ({ ...band, shape: "box" as const }))}
      table={{
        headers: ["Day", ...bands.map((band) => band.label)],
        rows: labels.map((label, index) => [longDay(label), ...bands.map((band) => rows[index]?.[band.key] ?? 0)]),
      }}
    >
      <div ref={ref} className="relative">
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${title}. Use the arrow keys to read each day, or show it as a table.`}
          aria-describedby={describedBy}
          tabIndex={0}
          onKeyDown={cursor.onKeyDown}
          onBlur={() => cursor.setActive(null)}
          onMouseLeave={() => cursor.setActive(null)}
          onMouseMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const ratio = (event.clientX - box.left - MARGIN.left) / plotWidth;
            cursor.setActive(Math.min(labels.length - 1, Math.max(0, Math.round(ratio * (labels.length - 1)))));
          }}
          className="block max-w-full rounded-md"
        >
          <ValueAxis ticks={ticks} y={y} width={width} label={valueLabel} />
          {stacked.map((band, index) => (
            <path key={band.key} d={areaPath(index)} strokeWidth="1.5" className={`${fillClass(band.color)} stroke-canvas`} fillOpacity="0.85" />
          ))}
          <CategoryAxis labels={labels} x={x} bottom={bottom} width={width} format={shortDay} />
          {active !== null && <line x1={x(active)} x2={x(active)} y1={MARGIN.top} y2={bottom} className="stroke-fg" strokeWidth="1" />}
        </svg>
        {active !== null && <Tooltip lines={lines} left={x(active)} width={width} />}
        <p id={describedBy} aria-live="polite" className="sr-only">
          {lines.join(". ")}
        </p>
      </div>
    </ChartFrame>
  );
}

/** Bars side by side per category (velocity). */
export function GroupedBarChart({
  title,
  categories,
  series,
  valueLabel,
  note,
}: {
  title: string;
  categories: string[];
  series: { key: string; label: string; color: SeriesColor; values: number[] }[];
  valueLabel: string;
  note?: ReactNode;
}) {
  const { ref, width } = useWidth();
  const cursor = useCursor(categories.length);
  const describedBy = useId();
  const height = 260;
  const ticks = niceTicks(Math.max(0, ...series.flatMap((s) => s.values)));
  const top = ticks[ticks.length - 1];
  const bottom = height - MARGIN.bottom;
  const plotWidth = width - MARGIN.left - MARGIN.right;
  const band = categories.length === 0 ? plotWidth : plotWidth / categories.length;
  const x = (index: number) => MARGIN.left + band * index + band / 2;
  const y = (value: number) => bottom - (value / top) * (bottom - MARGIN.top);
  const barWidth = Math.max(4, Math.min(36, (band * 0.7) / Math.max(1, series.length)));
  const active = cursor.active;
  const lines = active === null ? [] : [categories[active], ...series.map((s) => `${s.label}: ${formatValue(s.values[active])}`)];
  return (
    <ChartFrame
      title={title}
      note={note}
      legend={series.map((s) => ({ key: s.key, label: s.label, color: s.color, shape: "box" as const }))}
      table={{
        headers: ["Sprint", ...series.map((s) => s.label)],
        rows: categories.map((category, index) => [category, ...series.map((s) => s.values[index])]),
      }}
    >
      <div ref={ref} className="relative">
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${title}. Use the arrow keys to read each group, or show it as a table.`}
          aria-describedby={describedBy}
          tabIndex={0}
          onKeyDown={cursor.onKeyDown}
          onBlur={() => cursor.setActive(null)}
          onMouseLeave={() => cursor.setActive(null)}
          onMouseMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const index = Math.floor((event.clientX - box.left - MARGIN.left) / band);
            cursor.setActive(index >= 0 && index < categories.length ? index : null);
          }}
          className="block max-w-full rounded-md"
        >
          <ValueAxis ticks={ticks} y={y} width={width} label={valueLabel} />
          {active !== null && (
            <rect x={MARGIN.left + band * active} y={MARGIN.top} width={band} height={bottom - MARGIN.top} className="fill-hover" />
          )}
          {categories.map((category, index) =>
            series.map((s, seriesIndex) => {
              const value = s.values[index];
              const left = x(index) - (barWidth * series.length) / 2 + seriesIndex * barWidth;
              const barHeight = Math.max(0, bottom - y(value));
              return (
                <rect
                  key={`${category}-${s.key}`}
                  x={left + 1}
                  y={bottom - barHeight}
                  width={barWidth - 2}
                  height={barHeight}
                  rx="2"
                  className={fillClass(s.color)}
                />
              );
            }),
          )}
          <CategoryAxis labels={categories} x={x} bottom={bottom} width={width} format={(label) => label} />
        </svg>
        {active !== null && <Tooltip lines={lines} left={x(active)} width={width} />}
        <p id={describedBy} aria-live="polite" className="sr-only">
          {lines.join(". ")}
        </p>
      </div>
    </ChartFrame>
  );
}

export type Dot = { key: string; label: string; position: number; value: number; rolling: number; day: string };

/** Dots across a time range with a rolling average line (control chart). Positions run 0 to 1. */
export function DotChart({
  title,
  dots,
  range,
  valueLabel,
  note,
}: {
  title: string;
  dots: Dot[];
  range: { from: string; to: string };
  valueLabel: string;
  note?: ReactNode;
}) {
  const { ref, width } = useWidth();
  const cursor = useCursor(dots.length);
  const describedBy = useId();
  const height = 260;
  const ticks = niceTicks(Math.max(0, ...dots.map((dot) => dot.value)));
  const top = ticks[ticks.length - 1];
  const bottom = height - MARGIN.bottom;
  const plotWidth = width - MARGIN.left - MARGIN.right;
  const x = (position: number) => MARGIN.left + position * plotWidth;
  const y = (value: number) => bottom - (value / top) * (bottom - MARGIN.top);
  const active = cursor.active;
  const lines =
    active === null || !dots[active]
      ? []
      : [`${dots[active].label}, done ${longDay(dots[active].day)}`, `${valueLabel}: ${formatValue(dots[active].value)}`, `Rolling average: ${formatValue(dots[active].rolling)}`];
  const rolling = dots.map((dot, index) => `${index === 0 ? "M" : "L"} ${x(dot.position)} ${y(dot.rolling)}`).join(" ");
  return (
    <ChartFrame
      title={title}
      note={note}
      legend={[
        { key: "items", label: "Items", color: 0, shape: "box" },
        { key: "rolling", label: "Rolling average", color: 1, dash: DASHES[1] },
      ]}
      table={{
        headers: ["Item", "Done", valueLabel, "Rolling average"],
        rows: dots.map((dot) => [dot.label, longDay(dot.day), dot.value, dot.rolling]),
      }}
    >
      <div ref={ref} className="relative">
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${title}. Use the arrow keys to read each item, or show it as a table.`}
          aria-describedby={describedBy}
          tabIndex={0}
          onKeyDown={cursor.onKeyDown}
          onBlur={() => cursor.setActive(null)}
          onMouseLeave={() => cursor.setActive(null)}
          onMouseMove={(event) => {
            if (dots.length === 0) return;
            const box = event.currentTarget.getBoundingClientRect();
            const ratio = (event.clientX - box.left - MARGIN.left) / plotWidth;
            let nearest = 0;
            dots.forEach((dot, index) => {
              if (Math.abs(dot.position - ratio) < Math.abs(dots[nearest].position - ratio)) nearest = index;
            });
            cursor.setActive(nearest);
          }}
          className="block max-w-full rounded-md"
        >
          <ValueAxis ticks={ticks} y={y} width={width} label={valueLabel} />
          <CategoryAxis labels={[range.from, range.to]} x={(index) => x(index)} bottom={bottom} width={width} format={shortDay} />
          {dots.length > 1 && <path d={rolling} fill="none" strokeWidth="2" strokeDasharray={DASHES[1]} className={strokeClass(1)} />}
          {dots.map((dot, index) => (
            <circle
              key={dot.key}
              cx={x(dot.position)}
              cy={y(dot.value)}
              r={index === active ? 6 : 4}
              strokeWidth="2"
              className={`${fillClass(0)} stroke-canvas`}
            />
          ))}
        </svg>
        {active !== null && dots[active] && <Tooltip lines={lines} left={x(dots[active].position)} width={width} />}
        <p id={describedBy} aria-live="polite" className="sr-only">
          {lines.join(". ")}
        </p>
      </div>
    </ChartFrame>
  );
}

export type ChartSlice = { key: string; label: string; count: number; href: string | null; other?: boolean };

/** A pie with its legend as a list of links and counts (count by field, D20). */
export function PieChart({ title, slices, compact = false }: { title: string; slices: ChartSlice[]; compact?: boolean }) {
  const total = slices.reduce((sum, slice) => sum + slice.count, 0);
  const size = 160;
  const arcs = pieArcs(
    slices.map((slice) => slice.count),
    size / 2 - 4,
    size / 2,
  );
  const color = (slice: ChartSlice, index: number): SeriesColor => (slice.other ? "guide" : index);
  const percent = (count: number) => (total === 0 ? 0 : Math.round((count / total) * 100));
  return (
    <ChartFrame
      title={title}
      compact={compact}
      table={{ headers: ["Value", "Items", "Share"], rows: slices.map((slice) => [slice.label, slice.count, `${percent(slice.count)}%`]) }}
    >
      <div className="flex flex-wrap items-center gap-4">
        <svg width={size} height={size} role="img" aria-label={`${title}, ${total} items`} className="shrink-0">
          {arcs.map((d, index) => (
            <path key={slices[index].key} d={d} strokeWidth="2" className={`${fillClass(color(slices[index], index))} stroke-canvas`} />
          ))}
        </svg>
        <SliceList slices={slices} total={total} color={color} />
      </div>
    </ChartFrame>
  );
}

function SliceList({ slices, total, color }: { slices: ChartSlice[]; total: number; color: (slice: ChartSlice, index: number) => SeriesColor }) {
  return (
    <ul className="min-w-0 flex-1 space-y-1 text-sm">
      {slices.map((slice, index) => (
        <li key={slice.key} className="flex items-center gap-2">
          <span aria-hidden className={`inline-block size-3 shrink-0 rounded-sm ${bgClass(color(slice, index))}`} />
          {slice.href ? (
            <Link href={slice.href} className="min-w-0 truncate text-link">
              {slice.label}
            </Link>
          ) : (
            <span className="min-w-0 truncate">{slice.label}</span>
          )}
          <span className="ml-auto tabular-nums text-muted">
            {slice.count}
            <span className="sr-only"> of {total}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Horizontal bars, one per value, each a link to its items (count by field, D20). */
export function BarList({ title, slices, compact = false }: { title: string; slices: ChartSlice[]; compact?: boolean }) {
  const max = Math.max(1, ...slices.map((slice) => slice.count));
  const total = slices.reduce((sum, slice) => sum + slice.count, 0);
  return (
    <ChartFrame
      title={title}
      compact={compact}
      table={{ headers: ["Value", "Items"], rows: slices.map((slice) => [slice.label, slice.count]) }}
    >
      <ul className="space-y-1.5 text-sm">
        {slices.map((slice) => (
          <li key={slice.key} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-2">
            {slice.href ? (
              <Link href={slice.href} className="truncate text-link">
                {slice.label}
              </Link>
            ) : (
              <span className="truncate">{slice.label}</span>
            )}
            <span aria-hidden className="h-3 rounded-sm bg-hover">
              <span
                className={`block h-3 rounded-sm ${slice.other ? bgClass("guide") : bgClass(0)}`}
                style={{ width: `${(slice.count / max) * 100}%` }}
              />
            </span>
            <span className="tabular-nums text-muted">
              {slice.count}
              <span className="sr-only"> of {total}</span>
            </span>
          </li>
        ))}
      </ul>
    </ChartFrame>
  );
}
