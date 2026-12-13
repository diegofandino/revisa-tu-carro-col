import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "./contrast";

/**
 * Guards the active (dark) palette in globals.css against WCAG AA regressions:
 * text ≥ 4.5:1 (1.4.3), control boundaries ≥ 3:1 (1.4.11).
 */
const css = readFileSync(join(import.meta.dir, "../../app/globals.css"), "utf8");

/** Hex tokens declared directly in the first plain `:root { … }` block (nested rules excluded). */
function activeRootTokens(source: string): Record<string, string> {
  const block = source.match(/\n {2}:root \{\n([\s\S]*?)\n {2}\}\n/)?.[1];
  if (!block) throw new Error("No :root block found in globals.css");
  const tokens: Record<string, string> = {};
  for (const [, name, value] of block.matchAll(/^ {4}(--[\w-]+):\s*(#[0-9a-f]{3,6});/gim)) {
    tokens[name] = value;
  }
  return tokens;
}

const tokens = activeRootTokens(css);
const token = (name: string) => {
  const value = tokens[name];
  if (!value) throw new Error(`Missing token ${name}`);
  return value;
};

const TEXT_PAIRS: [string, string][] = [
  ["--fg", "--surface"],
  ["--fg", "--surface-raised"],
  ["--fg-muted", "--surface"],
  ["--fg-muted", "--surface-raised"],
  ["--accent", "--surface"],
  ["--accent", "--surface-raised"],
  ["--on-accent", "--accent"],
  ["--danger", "--surface"],
  ["--danger", "--surface-raised"],
  ["--success", "--surface"],
  ["--success", "--surface-raised"],
  ["--warning", "--surface"],
  ["--warning", "--surface-raised"],
  ["--plate-fg", "--plate-bg"],
];

const BOUNDARY_PAIRS: [string, string][] = [
  ["--border", "--surface"],
  ["--border", "--surface-raised"],
];

describe("active theme contrast (WCAG AA)", () => {
  it("reads the dark palette, not the light one kept for later", () => {
    expect(token("--surface")).toBe("#0d1014");
  });

  it.each(TEXT_PAIRS)("text %s on %s is at least 4.5:1", (fg, bg) => {
    expect(contrastRatio(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(BOUNDARY_PAIRS)("control boundary %s on %s is at least 3:1", (fg, bg) => {
    expect(contrastRatio(token(fg), token(bg))).toBeGreaterThanOrEqual(3);
  });
});
