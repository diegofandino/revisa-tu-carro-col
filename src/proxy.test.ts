import { afterEach, describe, expect, it, mock } from "bun:test";

// Fictional values: the proxy only needs a well-formed public config; no network is used. publicEnv()
// caches per process and bun runs all test files in one, so these match src/lib/env.test.ts.
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_EXAMPLE_NOT_A_REAL_KEY_000000";

let signedInAs: string | null = null;
mock.module("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getClaims: async () => ({ data: signedInAs ? { claims: { sub: signedInAs } } : null, error: null }) },
  }),
}));
const { NextRequest } = await import("next/server");
const { proxy } = await import("./proxy");

const saved = process.env.ENABLE_SERVER_TIMING;
const request = (path: string) => new NextRequest(new URL(path, "http://127.0.0.1:3000"));

describe("proxy Server-Timing header", () => {
  afterEach(() => {
    signedInAs = null;
    if (saved === undefined) delete process.env.ENABLE_SERVER_TIMING;
    else process.env.ENABLE_SERVER_TIMING = saved;
  });

  it("is absent when timing is disabled (pass-through and redirect)", async () => {
    delete process.env.ENABLE_SERVER_TIMING;
    const page = await proxy(request("/ingresar"));
    expect(page.headers.get("Content-Security-Policy")).toContain("nonce-");
    expect(page.headers.get("Server-Timing")).toBeNull();
    const redirect = await proxy(request("/panel"));
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get("Server-Timing")).toBeNull();
  });

  it("carries only the proxy's session check when enabled", async () => {
    process.env.ENABLE_SERVER_TIMING = "1";
    signedInAs = "11111111-1111-4111-8111-111111111111";
    const page = await proxy(request("/panel"));
    expect(page.headers.get("location")).toBeNull();
    expect(page.headers.get("Server-Timing")).toMatch(/^proxy-auth;dur=\d+\.\d$/);
  });

  it("is also set on the redirect branch when enabled", async () => {
    process.env.ENABLE_SERVER_TIMING = "1";
    const redirect = await proxy(request("/panel"));
    expect(redirect.status).toBe(307);
    expect(new URL(redirect.headers.get("location") ?? "").pathname).toBe("/ingresar");
    expect(redirect.headers.get("Server-Timing")).toMatch(/^proxy-auth;dur=\d+\.\d$/);
  });
});

const { unstable_doesMiddlewareMatch } = await import("next/experimental/testing/server");
const { config } = await import("./proxy");

describe("proxy matcher (task 017c)", () => {
  const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });

  it("skips the static service worker (no nonce CSP, no session work)", () => {
    expect(matches("/sw.js")).toBe(false);
  });

  it("still runs for pages, including look-alike paths", () => {
    expect(matches("/panel")).toBe(true);
    expect(matches("/sw.json")).toBe(true);
    expect(matches("/panel/sw.js")).toBe(true);
  });
});

describe("proxy matcher (task 017d)", () => {
  const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });

  it("skips the job route (called by Vercel without a session; it checks CRON_SECRET itself)", () => {
    expect(matches("/api/jobs/notifications-daily")).toBe(false);
  });

  it("still runs for look-alike paths", () => {
    expect(matches("/api/jobsx")).toBe(true);
    expect(matches("/panel/api/jobs/x")).toBe(true);
  });

  it("the job route is never redirected by the auth rules either", async () => {
    const { routeRedirect } = await import("@/lib/routing/route-redirect");
    expect(routeRedirect("/api/jobs/notifications-daily", "", false)).toBeNull();
    expect(routeRedirect("/api/jobs/notifications-daily", "", true)).toBeNull();
  });

  it("the static security headers (next.config) still apply to every path, the job route included", async () => {
    const { default: nextConfig } = await import("../next.config");
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = rules.find((r) => r.source === "/(.*)");
    expect(all?.headers.map((h) => h.key)).toEqual(
      expect.arrayContaining(["X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy"]),
    );
  });
});
