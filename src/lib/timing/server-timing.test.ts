import { describe, expect, it } from "bun:test";
import { formatServerTiming, isServerTimingEnabled } from "./server-timing";

describe("isServerTimingEnabled", () => {
  const cases: [string, Parameters<typeof isServerTimingEnabled>[0], boolean][] = [
    ["local development", { NODE_ENV: "development" }, true],
    ["development + opt-in", { NODE_ENV: "development", ENABLE_SERVER_TIMING: "1" }, true],
    ["production build, no opt-in", { NODE_ENV: "production" }, false],
    ["NODE_ENV unset, no opt-in", {}, false],
    ["test runner, no opt-in", { NODE_ENV: "test" }, false],
    ["production build + opt-in (local next start)", { NODE_ENV: "production", ENABLE_SERVER_TIMING: "1" }, true],
    ["NODE_ENV unset + opt-in", { ENABLE_SERVER_TIMING: "1" }, true],
    ["preview without opt-in (no inference from VERCEL_ENV)", { NODE_ENV: "production", VERCEL_ENV: "preview" }, false],
    ["preview + opt-in", { NODE_ENV: "production", VERCEL_ENV: "preview", ENABLE_SERVER_TIMING: "1" }, true],
    ["opt-in with another value", { NODE_ENV: "production", ENABLE_SERVER_TIMING: "true" }, false],
    ["Vercel production", { NODE_ENV: "production", VERCEL_ENV: "production" }, false],
    [
      "Vercel production + opt-in",
      { NODE_ENV: "production", VERCEL_ENV: "production", ENABLE_SERVER_TIMING: "1" },
      false,
    ],
    ["Vercel production + development", { NODE_ENV: "development", VERCEL_ENV: "production" }, false],
  ];
  for (const [name, env, expected] of cases) {
    it(`${name} → ${expected ? "on" : "off"}`, () => {
      expect(isServerTimingEnabled(env)).toBe(expected);
    });
  }
});

describe("formatServerTiming", () => {
  it("is empty without spans", () => {
    expect(formatServerTiming([])).toBe("");
  });

  it("lists every span (duplicates included) and the wall-clock total", () => {
    const value = formatServerTiming([
      { name: "auth", start: 100, dur: 3.24 },
      { name: "auth", start: 104, dur: 1 },
      { name: "due", start: 105, dur: 10 },
      { name: "vehicles", start: 106, dur: 2 },
    ]);
    expect(value).toBe("auth;dur=3.2, auth;dur=1.0, due;dur=10.0, vehicles;dur=2.0, total;dur=15.0");
  });

  it("can leave out the total (a single span would only repeat it)", () => {
    expect(formatServerTiming([{ name: "proxy-auth", start: 5, dur: 0.54 }], { withTotal: false })).toBe(
      "proxy-auth;dur=0.5",
    );
  });

  it("turns names into HTTP tokens", () => {
    expect(formatServerTiming([{ name: 'a b;c,"d"', start: 0, dur: 1 }])).toBe("a-b-c--d-;dur=1.0, total;dur=1.0");
    expect(formatServerTiming([{ name: "", start: 0, dur: 1 }])).toBe("-;dur=1.0, total;dur=1.0");
  });
});
