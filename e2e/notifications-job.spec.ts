import { expect, test } from "@playwright/test";
import { E2E_CRON_SECRET } from "./constants/cron";

// Task 017d: the job route is public (Vercel Schedules path target) and guarded by CRON_SECRET.
// The e2e server has a fake CRON_SECRET and no job secret, so even an authorized call stops at
// `job_secret_missing` before touching the database or sending anything.
const PATH = "/api/jobs/notifications-daily";

test("without the Authorization header: 401, empty body, security headers, no redirect", async ({ request }) => {
  const res = await request.get(PATH, { maxRedirects: 0 });
  expect(res.status()).toBe(401);
  expect(await res.text()).toBe("");
  const h = res.headers();
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h.location).toBeUndefined();
});

test("a wrong or differently sized secret: 401", async ({ request }) => {
  for (const authorization of [`Bearer ${E2E_CRON_SECRET}x`, "Bearer short", `Basic ${E2E_CRON_SECRET}`]) {
    const res = await request.get(PATH, { headers: { authorization } });
    expect(res.status()).toBe(401);
  }
});

test("other methods: 405", async ({ request }) => {
  const res = await request.post(PATH, { headers: { authorization: `Bearer ${E2E_CRON_SECRET}` } });
  expect(res.status()).toBe(405);
});

test("the right secret passes the gate; the unconfigured job answers a generic 500", async ({ request }) => {
  const res = await request.get(PATH, { headers: { authorization: `Bearer ${E2E_CRON_SECRET}` } });
  expect(res.status()).toBe(500);
  expect(await res.json()).toEqual({ ok: false });
});
