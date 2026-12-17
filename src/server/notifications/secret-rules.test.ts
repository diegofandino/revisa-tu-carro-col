import { describe, expect, it, mock } from "bun:test";
import { isPlaceholderSecret } from "./secret-rules";

mock.module("server-only", () => ({}));
const { cronSecret } = await import("./cron-secret");
const { notificationsJobSecret } = await import("./job-secret");

/** Parses KEY=value lines of .env.example (comments and blanks skipped). */
async function envExample(): Promise<Record<string, string>> {
  const text = await Bun.file(`${import.meta.dir}/../../../.env.example`).text();
  const entries = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)] as const);
  return Object.fromEntries(entries);
}

describe("placeholder secrets (review F1)", () => {
  it("the .env.example values of CRON_SECRET and NOTIFICATIONS_JOB_SECRET are rejected", async () => {
    const env = await envExample();
    expect(env.CRON_SECRET).toBeDefined();
    expect(env.NOTIFICATIONS_JOB_SECRET).toBeDefined();
    expect(cronSecret(env)).toBeNull();
    expect(notificationsJobSecret(env)).toBeNull();
  });

  it("detects the EXAMPLE_ prefix and the NOT_A_REAL marker anywhere", () => {
    expect(isPlaceholderSecret("EXAMPLE_x".padEnd(40, "0"))).toBe(true);
    expect(isPlaceholderSecret("abcNOT_A_REALdef".padEnd(40, "0"))).toBe(true);
    expect(isPlaceholderSecret("fake-test-only-random-looking-value-000000")).toBe(false);
  });

  it("long, random-looking values are still accepted", () => {
    const value = "q9VnS3xYk2Lr7Tz0Wb4Hc8Mf1Pd6Ga5Je";
    expect(cronSecret({ CRON_SECRET: value })).toBe(value);
    expect(notificationsJobSecret({ NOTIFICATIONS_JOB_SECRET: value })).toBe(value);
  });
});
