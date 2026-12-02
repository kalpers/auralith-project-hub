import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The design tokens in `globals.css`, each with its light and dark value (Phase 3, D1). */
export type Token = { light: string; dark: string };

const css = readFileSync(fileURLToPath(new URL("../../src/app/globals.css", import.meta.url)), "utf8");

export function readTokens(source = css): Map<string, Token> {
  const tokens = new Map<string, Token>();
  const pattern = /--([a-z0-9-]+):\s*light-dark\(\s*(#[0-9a-f]{6})\s*,\s*(#[0-9a-f]{6})\s*\)/gi;
  for (const [, name, light, dark] of source.matchAll(pattern)) {
    tokens.set(name, { light: light.toLowerCase(), dark: dark.toLowerCase() });
  }
  return tokens;
}

export const TOKENS = readTokens();

function token(name: string): Token {
  const found = TOKENS.get(name);
  if (!found) throw new Error(`No token --${name} in globals.css`);
  return found;
}

/** Surfaces text and controls sit on. */
export const SURFACES = ["color-canvas", "color-sidebar", "color-raised", "color-hover"];

export const LIGHT_BACKGROUNDS = SURFACES.map((name) => token(name).light);
export const DARK_BACKGROUNDS = SURFACES.map((name) => token(name).dark);
export { token };
