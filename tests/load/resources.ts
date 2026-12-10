import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { promisify } from "node:util";

import type postgres from "postgres";

const run = promisify(execFile);

/** Every 5 seconds (Phase 21 D8). Memory in MB, CPU as a share of one core. */
export type ResourceSample = {
  at: number;
  processes: Record<string, { cpu: number; memoryMb: number }>;
  database: { active: number; idle: number; waitingOnLocks: number };
  postgresContainer?: { cpu: number; memoryMb: number };
  driverLoopDelayMs: number;
};

const INTERVAL_MS = 5_000;

/** Total CPU seconds and memory of each process and everything it started, on Windows. */
const windowsLoop = (pids: string) => `
$roots = @(${pids})
while ($true) {
  $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime
  $out = @{}
  foreach ($root in $roots) {
    $set = New-Object 'System.Collections.Generic.HashSet[int]'
    [void]$set.Add([int]$root)
    do {
      $added = $false
      foreach ($p in $all) { if ($set.Contains([int]$p.ParentProcessId) -and $set.Add([int]$p.ProcessId)) { $added = $true } }
    } while ($added)
    $cpu = 0.0; $mem = 0.0
    foreach ($p in $all) { if ($set.Contains([int]$p.ProcessId)) { $cpu += ($p.KernelModeTime + $p.UserModeTime) / 1e7; $mem += $p.WorkingSetSize } }
    $out["$root"] = @($cpu, $mem)
  }
  $out | ConvertTo-Json -Compress
  Start-Sleep -Milliseconds ${INTERVAL_MS}
}`;

export class ResourceSampler {
  readonly samples: ResourceSample[] = [];
  private child: ChildProcess | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly loop = monitorEventLoopDelay({ resolution: 20 });
  private last = new Map<string, { at: number; cpu: number }>();
  private latest: Record<string, { cpu: number; memoryMb: number }> = {};
  private container: { cpu: number; memoryMb: number } | undefined;
  private containerBusy = false;

  constructor(
    private readonly roots: Record<string, number>,
    private readonly owner: ReturnType<typeof postgres>,
    private readonly databaseName: string,
    private readonly containerName = "auralith_projects-postgres-1",
  ) {}

  start(): void {
    this.loop.enable();
    const names = new Map(Object.entries(this.roots).map(([name, pid]) => [String(pid), name]));
    const pids = [...names.keys()].join(",");
    if (process.platform === "win32") {
      this.child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsLoop(pids)], { stdio: ["ignore", "pipe", "ignore"] });
      createInterface({ input: this.child.stdout! }).on("line", (line) => {
        try {
          const parsed = JSON.parse(line) as Record<string, [number, number]>;
          for (const [pid, [cpu, memory]] of Object.entries(parsed)) this.record(names.get(pid)!, cpu, memory);
        } catch {
          // A partial line; the next one follows in 5 seconds.
        }
      });
    }
    this.timer = setInterval(() => void this.tick(names), INTERVAL_MS);
  }

  private record(name: string, cpuSeconds: number, memoryBytes: number): void {
    const now = performance.now();
    const before = this.last.get(name);
    this.last.set(name, { at: now, cpu: cpuSeconds });
    const cpu = before ? (cpuSeconds - before.cpu) / ((now - before.at) / 1000) : 0;
    this.latest[name] = { cpu: Math.round(cpu * 100) / 100, memoryMb: Math.round(memoryBytes / 1024 / 1024) };
  }

  private async tick(names: Map<string, string>): Promise<void> {
    if (process.platform !== "win32") await this.sampleWithPs(names);
    if (!this.containerBusy) void this.sampleContainer();
    const [row] = await this.owner<{ active: number; idle: number; locks: number }[]>`
      select count(*) filter (where state = 'active')::int as active,
             count(*) filter (where state like 'idle%')::int as idle,
             count(*) filter (where wait_event_type = 'Lock')::int as locks
      from pg_stat_activity where datname = ${this.databaseName} and pid <> pg_backend_pid()`.catch(() => [{ active: -1, idle: -1, locks: -1 }]);
    this.samples.push({
      at: performance.now(),
      processes: { ...this.latest },
      database: { active: row.active, idle: row.idle, waitingOnLocks: row.locks },
      ...(this.container && { postgresContainer: this.container }),
      driverLoopDelayMs: Math.round(this.loop.percentile(99) / 1e6),
    });
    this.loop.reset();
  }

  private async sampleWithPs(names: Map<string, string>): Promise<void> {
    const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,rss=,cputimes="]).catch(() => ({ stdout: "" }));
    const rows = stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
    for (const [pid, name] of names) {
      const set = new Set([Number(pid)]);
      let added = true;
      while (added) {
        added = false;
        for (const [id, parent] of rows) if (set.has(parent) && !set.has(id)) added = Boolean(set.add(id));
      }
      const mine = rows.filter(([id]) => set.has(id));
      this.record(name, mine.reduce((sum, row) => sum + row[3], 0), mine.reduce((sum, row) => sum + row[2] * 1024, 0));
    }
  }

  private async sampleContainer(): Promise<void> {
    this.containerBusy = true;
    try {
      const { stdout } = await run("docker", ["stats", "--no-stream", "--format", "{{.CPUPerc}};{{.MemUsage}}", this.containerName]);
      const [cpu, memory] = stdout.trim().split(";");
      const [amount, unit] = /([\d.]+)\s*([KMG]i?B)/.exec(memory)!.slice(1);
      const factor = unit.startsWith("G") ? 1024 : unit.startsWith("K") ? 1 / 1024 : 1;
      this.container = { cpu: Number.parseFloat(cpu) / 100, memoryMb: Math.round(Number(amount) * factor) };
    } catch {
      this.container = undefined;
    } finally {
      this.containerBusy = false;
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.child?.kill();
    this.loop.disable();
  }
}
