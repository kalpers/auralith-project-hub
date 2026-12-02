import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * Screens use only the theme tokens (Phase 3, D1). Tailwind's palette is off, so a palette class
 * would draw nothing; this test says so at once instead of leaving an unstyled control.
 */
const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const RAW = [
  // Tailwind palette classes such as bg-blue-600 or text-red-500/80.
  new RegExp(String.raw`\b[a-z-]+-(?:${PALETTE})-\d{2,3}\b`),
  // Arbitrary colors such as bg-[#123456] or text-[rgb(0,0,0)].
  /-\[(?:#|rgb|hsl|oklch|color)/,
  // Inline styles with a color.
  /(?:color|background|border(?:Color)?|fill|stroke)\s*:\s*["'](?:#|rgb|hsl)/,
];

function rawColorsIn(source: string): string[] {
  return source.split("\n").filter((line) => RAW.some((pattern) => pattern.test(line)));
}

describe("raw colors", () => {
  it("appear in no component or screen", () => {
    const files = globSync("src/**/*.tsx");
    expect(files.length).toBeGreaterThan(10);
    const found = files.flatMap((file) =>
      rawColorsIn(readFileSync(file, "utf8")).map((line) => `${file}: ${line.trim()}`),
    );
    expect(found).toEqual([]);
  });

  it("are caught", () => {
    expect(rawColorsIn('<p className="text-red-500">')).toHaveLength(1);
    expect(rawColorsIn('<div className="bg-[#123456] p-2">')).toHaveLength(1);
    expect(rawColorsIn('<span style={{ color: "#fff" }}>')).toHaveLength(1);
    expect(rawColorsIn('<p className="bg-accent text-on-accent border-danger">')).toEqual([]);
  });
});
