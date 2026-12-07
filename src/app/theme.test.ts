import { describe, expect, it } from "vitest";

import { contrast } from "@/infrastructure/color/contrast";
import { separation, VISIONS } from "@/infrastructure/color/separation";

import { readTokens, SURFACES, token, TOKENS } from "../../tests/helpers/theme-tokens";

/** WCAG 2.2 AA (Phase 3, D13, D14): 4.5:1 for text, 3:1 for controls and focus rings. */
const TEXT = 4.5;
const NON_TEXT = 3;
const STATES = ["success", "warning", "danger", "info"];
const PROJECT_COLORS = ["teal", "green", "olive", "ochre", "rust", "rose", "plum", "slate"];
const CHART_SERIES = Array.from({ length: 8 }, (_, index) => `color-chart-${index + 1}`);
/**
 * Neighboring chart colors stay apart for every kind of color vision (Phase 16 D2), in OKLab times
 * 100: 8 for each kind of color blindness and 15 for full color vision.
 */
const CVD_MINIMUM = 8;
const NORMAL_MINIMUM = 15;

type Pair = [foreground: string, background: string, minimum: number];

const pairs: Pair[] = [
  ...SURFACES.flatMap((surface): Pair[] => [
    ["color-fg", surface, TEXT],
    ["color-muted", surface, TEXT],
    ["color-link", surface, TEXT],
    ["color-accent", surface, TEXT],
    ["color-control", surface, NON_TEXT],
    ["color-focus", surface, NON_TEXT],
    ...STATES.map((state): Pair => [`color-${state}`, surface, TEXT]),
  ]),
  ["color-on-accent", "color-accent", TEXT],
  ["color-on-accent", "color-accent-hover", TEXT],
  ["color-fg", "color-accent-soft", TEXT],
  ["color-link", "color-accent-soft", TEXT],
  ["color-accent", "color-accent-soft", TEXT],
  ["color-focus", "color-accent-soft", NON_TEXT],
  ...STATES.flatMap((state): Pair[] => [
    [`color-${state}`, `color-${state}-soft`, TEXT],
    ["color-fg", `color-${state}-soft`, TEXT],
    ["color-focus", `color-${state}-soft`, NON_TEXT],
  ]),
  // Initials on a project's color, and the color tile against every surface (Phase 4 D12).
  ...PROJECT_COLORS.flatMap((color): Pair[] => [
    ["color-on-project", `color-project-${color}`, TEXT],
    ...SURFACES.map((surface): Pair => [`color-project-${color}`, surface, NON_TEXT]),
  ]),
  // Chart marks against every surface they are drawn on (Phase 16 D2).
  ...CHART_SERIES.flatMap((series) => SURFACES.map((surface): Pair => [series, surface, NON_TEXT])),
];

describe("theme tokens", () => {
  it("are all read from globals.css", () => {
    expect(TOKENS.size).toBe(39);
  });

  for (const mode of ["light", "dark"] as const) {
    it.each(pairs)(`${mode}: %s on %s reaches %d:1`, (foreground, background, minimum) => {
      const ratio = contrast(token(foreground)[mode], token(background)[mode]);
      expect(ratio).toBeGreaterThanOrEqual(minimum);
    });
  }

  for (const mode of ["light", "dark"] as const) {
    const neighbors = CHART_SERIES.slice(1).map((series, index) => [CHART_SERIES[index], series] as const);
    it.each(VISIONS.flatMap((vision) => neighbors.map(([a, b]) => [a, b, vision] as const)))(
      `${mode}: %s and %s stay apart for %s vision`,
      (a, b, vision) => {
        const distance = separation(token(a)[mode], token(b)[mode], vision);
        expect(distance).toBeGreaterThanOrEqual(vision === "normal" ? NORMAL_MINIMUM : CVD_MINIMUM);
      },
    );
  }

  it("catch chart colors too close together", () => {
    expect(separation("#c4560f", "#d1393a", "deutan")).toBeLessThan(CVD_MINIMUM);
  });

  it("catch a token below the minimum", () => {
    const broken = readTokens(
      "--color-fg: light-dark(#aaaaaa, #e6e9e7); --color-canvas: light-dark(#ffffff, #151817);",
    );
    expect(contrast(broken.get("color-fg")!.light, broken.get("color-canvas")!.light)).toBeLessThan(TEXT);
  });
});
