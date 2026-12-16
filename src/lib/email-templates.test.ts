import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "./color/contrast";

/**
 * Guards the Supabase Auth email templates (supabase/templates/*.html):
 * links must keep pointing at our /auth/confirm step, no remote resources other than our logo,
 * and the dark palette must meet WCAG AA text contrast (4.5:1).
 */
const templatesDir = join(import.meta.dir, "../../supabase/templates");
const read = (file: string) => readFileSync(join(templatesDir, file), "utf8");

const TEMPLATES = [
  {
    file: "confirmation.html",
    href: "{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/panel",
  },
  {
    file: "recovery.html",
    href: "{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/restablecer",
  },
];

/** Hex tokens of the active (dark) `:root` block in globals.css, parsed as in color/theme-contrast.test.ts. */
function darkTokens(): Record<string, string> {
  const css = readFileSync(join(import.meta.dir, "../app/globals.css"), "utf8");
  const block = css.match(/\n {2}:root \{\n([\s\S]*?)\n {2}\}\n/)?.[1];
  if (!block) throw new Error("No :root block found in globals.css");
  const tokens: Record<string, string> = {};
  for (const [, name, value] of block.matchAll(/^ {4}(--[\w-]+):\s*(#[0-9a-f]{3,6});/gim)) {
    tokens[name] = value.toLowerCase();
  }
  return tokens;
}

// Email palette: literal hex values (email clients have no CSS variables), kept equal to the app's dark tokens.
const BG = "#0d1014";
const RAISED = "#161b21";
const BORDER_SUBTLE = "#262d36";
const FG = "#e7ebf0";
const MUTED = "#97a1ad";
const ACCENT = "#34d399";
const ON_ACCENT = BG;

describe("email palette matches the app's dark theme tokens", () => {
  const tokens = darkTokens();
  it.each([
    ["--surface", BG],
    ["--surface-raised", RAISED],
    ["--border-subtle", BORDER_SUBTLE],
    ["--fg", FG],
    ["--fg-muted", MUTED],
    ["--accent", ACCENT],
    ["--on-accent", ON_ACCENT],
  ])("%s", (name, value) => {
    expect(tokens[name]).toBe(value);
  });
});

describe.each(TEMPLATES)("email template $file", ({ file, href }) => {
  const html = read(file);

  it("links only to the /auth/confirm step (button + fallback link)", () => {
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual([href, href]);
  });

  it("loads no remote resource other than our own logo", () => {
    const srcs = [...html.matchAll(/src="([^"]*)"/g)].map((m) => m[1]);
    expect(srcs).toEqual(["{{ .SiteURL }}/icons/icon-192.png"]);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<link\b|@import|url\(/i);
  });

  it("declares dark and light color-scheme support", () => {
    expect(html).toContain('<meta name="color-scheme" content="dark light">');
    expect(html).toContain('<meta name="supported-color-schemes" content="dark light">');
    const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
    expect(styles).toEqual([":root { color-scheme: dark light; }"]);
  });

  it("is Spanish, titled, and the logo has alt text", () => {
    expect(html).toMatch(/<html lang="es">/);
    expect(html.match(/<title>([^<]*)<\/title>/)?.[1]?.trim()).toBeTruthy();
    const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toMatch(/\salt="[^"]+"/);
  });

  it("ships at most one short HTML comment, without repo paths", () => {
    const comments = [...html.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1]);
    expect(comments.length).toBeLessThanOrEqual(1);
    for (const c of comments) {
      expect(c.length).toBeLessThan(100);
      expect(c).not.toMatch(/src\/|supabase\/|\.css|\.ts/);
    }
  });

  it("uses only the audited palette colors", () => {
    const colors = new Set([...html.matchAll(/#[0-9a-f]{6}\b/gi)].map((m) => m[0].toLowerCase()));
    expect([...colors].sort()).toEqual([BG, RAISED, BORDER_SUBTLE, ACCENT, MUTED, FG].sort());
  });
});

describe("email palette contrast (WCAG AA text ≥ 4.5:1)", () => {
  const pairs: [string, string, string][] = [
    ["text on card", FG, RAISED],
    ["muted text on card", MUTED, RAISED],
    ["link on card", ACCENT, RAISED],
    ["button label on accent", ON_ACCENT, ACCENT],
    ["muted footer on page", MUTED, BG],
    ["text on page", FG, BG],
  ];
  it.each(pairs)("%s", (_label, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});
