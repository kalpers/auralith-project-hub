import {
  CATEGORY_LABELS,
  type StatusCategory,
  type WorkflowDefinition,
} from "@/modules/workflows/workflow-rules";

const BOX_WIDTH = 140;
const BOX_HEIGHT = 64;
const GAP = 48;
const ARC_STEP = 18;

const BOX_STYLE: Record<StatusCategory, string> = {
  todo: "fill-hover stroke-control",
  in_progress: "fill-info-soft stroke-info",
  done: "fill-success-soft stroke-success",
};

/** Cuts a name to fit a box; the full name is in the box's title and in the lists beside it. */
function fit(name: string, max = 18): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/**
 * A picture of a workflow drawn from its definition (3.3, Phase 6 C3): statuses in order, colored
 * by category; moves forward as arcs above, back as arcs below; "from any" written in the box.
 * Our own SVG. The lists beside it say the same in text, so the picture is decorative for screen
 * readers apart from its summary.
 */
export function WorkflowDiagram({ definition }: { definition: WorkflowDefinition }) {
  const { statuses, transitions } = definition;
  const index = new Map(statuses.map((status, i) => [status.id, i]));
  const fromAny = new Set(transitions.filter((t) => t.from === null).map((t) => t.to));
  const direct = transitions.filter(
    (t) => t.from !== null && index.has(t.from) && index.has(t.to),
  );
  const above = direct.filter((t) => index.get(t.from!)! < index.get(t.to)!);
  const below = direct.filter((t) => index.get(t.from!)! > index.get(t.to)!);
  const span = (t: (typeof direct)[number]) => Math.abs(index.get(t.from!)! - index.get(t.to)!);
  const height = (list: typeof direct) => (list.length === 0 ? 8 : Math.max(...list.map(span)) * ARC_STEP + 24);
  const top = height(above);
  const width = Math.max(1, statuses.length) * (BOX_WIDTH + GAP) - GAP + 16;
  const total = top + BOX_HEIGHT + height(below);
  const centre = (i: number) => 8 + i * (BOX_WIDTH + GAP) + BOX_WIDTH / 2;

  const arc = (t: (typeof direct)[number], up: boolean, key: string) => {
    const from = index.get(t.from!)!;
    const to = index.get(t.to)!;
    const x1 = centre(from) + (up ? 12 : -12);
    const x2 = centre(to) + (up ? -12 : 12);
    const y = up ? top : top + BOX_HEIGHT;
    const lift = span(t) * ARC_STEP + 10;
    const control = up ? y - lift : y + lift;
    return (
      <path
        key={key}
        d={`M ${x1} ${y} C ${x1} ${control}, ${x2} ${control}, ${x2} ${y}`}
        className="fill-none stroke-muted"
        strokeWidth={1.5}
        markerEnd="url(#workflow-arrow)"
      />
    );
  };

  const summary = `${statuses.length} statuses and ${transitions.length} transitions.`;
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-canvas p-2" tabIndex={0} role="region" aria-label="Workflow diagram">
      <svg
        role="img"
        aria-label={`Workflow diagram: ${summary}`}
        width={width}
        height={total}
        viewBox={`0 0 ${width} ${total}`}
        className="block"
      >
        <defs>
          <marker id="workflow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="fill-muted" />
          </marker>
        </defs>
        {above.map((t, i) => arc(t, true, `a-${i}`))}
        {below.map((t, i) => arc(t, false, `b-${i}`))}
        {statuses.map((status, i) => {
          const x = 8 + i * (BOX_WIDTH + GAP);
          const initial = definition.initial === status.id;
          return (
            <g key={status.id}>
              <title>{status.name}</title>
              <rect
                x={x}
                y={top}
                width={BOX_WIDTH}
                height={BOX_HEIGHT}
                rx={8}
                strokeWidth={initial ? 3 : 1.5}
                className={BOX_STYLE[status.category]}
              />
              <text x={x + 10} y={top + 20} className="fill-fg text-[13px] font-semibold">
                {fit(status.name || "Unnamed")}
              </text>
              <text x={x + 10} y={top + 37} className="fill-muted text-[11px]">
                {CATEGORY_LABELS[status.category]}
                {initial ? " · start" : ""}
              </text>
              {fromAny.has(status.id) && (
                <text x={x + 10} y={top + 53} className="fill-muted text-[11px]">
                  From any status
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
