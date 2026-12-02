import { describe, expect, it } from "vitest";

import { contrast } from "@/infrastructure/color/contrast";

import { readTokens, SURFACES, token, TOKENS } from "../../tests/helpers/theme-tokens";

/** WCAG 2.2 AA (Phase 3, D13, D14): 4.5:1 for text, 3:1 for controls and focus rings. */
const TEXT = 4.5;
const NON_TEXT = 3;
const STATES = ["success", "warning", "danger", "info"];
const PROJECT_COLORS = ["teal", "green", "olive", "ochre", "rust", "rose", "plum", "slate"];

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
];

describe("theme tokens", () => {
  it("are all read from globals.css", () => {
    expect(TOKENS.size).toBe(31);
  });

  for (const mode of ["light", "dark"] as const) {
    it.each(pairs)(`${mode}: %s on %s reaches %d:1`, (foreground, background, minimum) => {
      const ratio = contrast(token(foreground)[mode], token(background)[mode]);
      expect(ratio).toBeGreaterThanOrEqual(minimum);
    });
  }

  it("catch a token below the minimum", () => {
    const broken = readTokens(
      "--color-fg: light-dark(#aaaaaa, #e6e9e7); --color-canvas: light-dark(#ffffff, #151817);",
    );
    expect(contrast(broken.get("color-fg")!.light, broken.get("color-canvas")!.light)).toBeLessThan(TEXT);
  });
});
