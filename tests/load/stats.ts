/** Timings and failures of a load run, by kind of step (Phase 21 D8). */

export type Phase = "ramp" | "steady" | "stress" | "settle";

export type Sample = { kind: string; phase: Phase; at: number; ms: number; ok: boolean; code?: string };

export type Summary = {
  kind: string;
  count: number;
  failures: number;
  median: number;
  p95: number;
  p99: number;
  max: number;
  codes: Record<string, number>;
};

/** The nearest-rank percentile of sorted values: the smallest value at or above that share. */
export function percentile(sorted: readonly number[], share: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil(share * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

export function summarize(kind: string, samples: readonly Sample[]): Summary {
  const times = samples.filter((sample) => sample.ok).map((sample) => sample.ms).sort((a, b) => a - b);
  const codes: Record<string, number> = {};
  for (const sample of samples) {
    if (!sample.ok) codes[sample.code ?? "failed"] = (codes[sample.code ?? "failed"] ?? 0) + 1;
  }
  return {
    kind,
    count: samples.length,
    failures: samples.filter((sample) => !sample.ok).length,
    median: round(percentile(times, 0.5)),
    p95: round(percentile(times, 0.95)),
    p99: round(percentile(times, 0.99)),
    max: round(times.at(-1) ?? Number.NaN),
    codes,
  };
}

const round = (value: number) => (Number.isNaN(value) ? value : Math.round(value));

export class Recorder {
  readonly samples: Sample[] = [];
  phase: Phase = "ramp";

  constructor(private readonly clock: () => number = () => performance.now()) {}

  add(kind: string, ms: number, ok = true, code?: string): void {
    this.samples.push({ kind, phase: this.phase, at: this.clock(), ms, ok, ...(code && { code }) });
  }

  /** Times `work`, recording a failure with the thrown error's code, and passes the error on. */
  async time<T>(kind: string, work: () => Promise<T>): Promise<T> {
    const started = this.clock();
    try {
      const result = await work();
      this.add(kind, this.clock() - started);
      return result;
    } catch (error) {
      this.add(kind, this.clock() - started, false, codeOf(error));
      throw error;
    }
  }

  summaries(phase: Phase): Summary[] {
    const byKind = new Map<string, Sample[]>();
    for (const sample of this.samples) {
      if (sample.phase !== phase) continue;
      byKind.set(sample.kind, [...(byKind.get(sample.kind) ?? []), sample]);
    }
    return [...byKind.keys()].sort().map((kind) => summarize(kind, byKind.get(kind)!));
  }
}

/** An error's code for the results: a status or a short name, never its message, which may hold content. */
export function codeOf(error: unknown): string {
  if (error instanceof StepError) return error.code;
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  return "error";
}

export class StepError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Picks a key with chance in proportion to its weight. */
export function weighted<K extends string>(weights: Record<K, number>, random: () => number): K {
  const entries = Object.entries(weights) as [K, number][];
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let point = random() * total;
  for (const [key, weight] of entries) {
    point -= weight;
    if (point < 0) return key;
  }
  return entries[entries.length - 1][0];
}

/** Growth from the first to the last minute of a series of [time in ms, value] (D8). */
export function growth(series: readonly [number, number][], windowMs = 60_000): number {
  if (series.length < 2) return 0;
  const start = series[0][0];
  const end = series[series.length - 1][0];
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const first = mean(series.filter(([at]) => at - start <= windowMs).map(([, value]) => value));
  const last = mean(series.filter(([at]) => end - at <= windowMs).map(([, value]) => value));
  return first === 0 ? 0 : (last - first) / first;
}
