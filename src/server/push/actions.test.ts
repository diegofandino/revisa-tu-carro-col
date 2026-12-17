import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callsOf, fakeSupabase } from "@/server/testing/fake-supabase";

/**
 * The Server Actions with the session and the Supabase client mocked at their module boundary.
 * RLS and the definer function are covered by pgTAP (08_push_optin.test.sql); here: session check,
 * fail-safe config, input validation, own-row filters and error mapping.
 */
mock.module("server-only", () => ({}));
let currentUser: { id: string; email: string | null } | null = null;
let client: SupabaseClient;
mock.module("@/server/auth/session", () => ({ getCurrentUser: async () => currentUser }));
mock.module("@/lib/supabase/server", () => ({ createClient: async () => client }));
mock.module("web-push", () => ({
  WebPushError: class extends Error {},
  sendNotification: async () => {
    throw new Error("no network in unit tests");
  },
}));

const { pushStatusAction, sendTestPushAction, subscribePushAction, unsubscribePushAction } = await import("./actions");
const { PUSH_MESSAGES } = await import("./constants/messages");

const USER = "11111111-1111-4111-8111-111111111111";
const P256DH = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";
const ENDPOINT = "https://web.push.apple.com/fake-device";
const SUB = { endpoint: ENDPOINT, keys: { p256dh: P256DH, auth: AUTH } };
const VAPID = {
  VAPID_SUBJECT: "mailto:no-reply@example.test",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: `B${"A".repeat(86)}`,
  VAPID_PRIVATE_KEY: "F".repeat(43),
};
const saved = Object.fromEntries(Object.keys(VAPID).map((n) => [n, process.env[n]]));

beforeEach(() => {
  currentUser = { id: USER, email: null };
  Object.assign(process.env, VAPID);
  client = fakeSupabase().client;
});
afterEach(() => {
  for (const [n, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[n];
    else process.env[n] = v;
  }
});

describe("every push action requires a session", () => {
  it.each([
    ["subscribe", () => subscribePushAction(SUB)],
    ["unsubscribe", () => unsubscribePushAction(ENDPOINT)],
    ["status", () => pushStatusAction(ENDPOINT)],
    ["send test", () => sendTestPushAction()],
  ])("%s", async (_name, run) => {
    currentUser = null;
    const fake = fakeSupabase();
    client = fake.client;
    expect(await run()).toEqual({ ok: false, message: PUSH_MESSAGES.sessionEnded });
    expect(fake.queries).toHaveLength(0);
    expect(fake.rpcs).toHaveLength(0);
  });
});

describe("subscribePushAction", () => {
  it("registers through the definer function with only the validated fields", async () => {
    const fake = fakeSupabase({ "rpc:register_push_subscription": [{ data: "new-id", error: null }] });
    client = fake.client;
    expect(await subscribePushAction({ ...SUB, expirationTime: null, user_id: "forged" })).toEqual({
      ok: true,
      message: PUSH_MESSAGES.subscribed,
      subscribed: true,
    });
    expect(fake.rpcs).toEqual([
      { fn: "register_push_subscription", args: { p_endpoint: ENDPOINT, p_p256dh: P256DH, p_auth: AUTH } },
    ]);
  });

  it("fails safe when VAPID is not configured (nothing stored)", async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    const fake = fakeSupabase();
    client = fake.client;
    expect(await subscribePushAction(SUB)).toEqual({ ok: false, message: PUSH_MESSAGES.notConfigured });
    expect(fake.rpcs).toHaveLength(0);
  });

  it.each([
    ["endpoint outside the allowlist", { ...SUB, endpoint: "https://evil.example/x" }],
    ["oversized endpoint", { ...SUB, endpoint: `${ENDPOINT}/${"a".repeat(1000)}` }],
    ["bad key", { ...SUB, keys: { p256dh: "short", auth: AUTH } }],
    ["not an object", "endpoint"],
  ])("rejects %s before touching the database", async (_label, input) => {
    const fake = fakeSupabase();
    client = fake.client;
    expect(await subscribePushAction(input)).toEqual({ ok: false, message: PUSH_MESSAGES.invalidSubscription });
    expect(fake.rpcs).toHaveLength(0);
  });

  it("maps the per-user cap and hides unknown errors", async () => {
    client = fakeSupabase({
      "rpc:register_push_subscription": [
        { data: null, error: { code: "P0001", message: "push_subscription_limit_reached", details: "limit=10" } },
      ],
    }).client;
    expect(await subscribePushAction(SUB)).toEqual({
      ok: false,
      message: "Ya tienes avisos activados en 10 dispositivos. Desactiva uno para activar este.",
    });
    client = fakeSupabase({
      "rpc:register_push_subscription": [{ data: null, error: { code: "23514", message: "check violation x" } }],
    }).client;
    expect(await subscribePushAction(SUB)).toEqual({ ok: false, message: PUSH_MESSAGES.saveFailed });
  });
});

describe("unsubscribePushAction", () => {
  it("deletes only the caller's row for this endpoint and reports that it did", async () => {
    const fake = fakeSupabase({ push_subscriptions: [{ data: [{ id: "row" }], error: null }] });
    client = fake.client;
    expect(await unsubscribePushAction(ENDPOINT)).toEqual({
      ok: true,
      message: PUSH_MESSAGES.unsubscribed,
      subscribed: false,
      removed: true,
    });
    expect(callsOf(fake.queries[0], "select")).toEqual([["id"]]);
    expect(fake.queries[0].table).toBe("push_subscriptions");
    expect(callsOf(fake.queries[0], "delete")).toHaveLength(1);
    expect(callsOf(fake.queries[0], "eq")).toEqual([
      ["user_id", USER],
      ["endpoint", ENDPOINT],
    ]);
  });

  it("removed is false when the caller had no row (the device belongs to another user)", async () => {
    client = fakeSupabase({ push_subscriptions: [{ data: [], error: null }] }).client;
    expect(await unsubscribePushAction(ENDPOINT)).toMatchObject({ ok: true, removed: false });
  });

  it("rejects an invalid endpoint and reports database errors generically", async () => {
    expect(await unsubscribePushAction({ endpoint: ENDPOINT })).toEqual({
      ok: false,
      message: PUSH_MESSAGES.invalidSubscription,
    });
    client = fakeSupabase({ push_subscriptions: [{ data: null, error: { code: "XX000" } }] }).client;
    expect(await unsubscribePushAction(ENDPOINT)).toEqual({ ok: false, message: PUSH_MESSAGES.saveFailed });
  });
});

describe("pushStatusAction", () => {
  it("true only when the caller owns the row (read-only)", async () => {
    const fake = fakeSupabase({ push_subscriptions: [{ data: [{ id: "x" }], error: null }] });
    client = fake.client;
    expect(await pushStatusAction(ENDPOINT)).toEqual({ ok: true, subscribed: true });
    expect(callsOf(fake.queries[0], "eq")).toEqual([
      ["user_id", USER],
      ["endpoint", ENDPOINT],
    ]);
    expect(callsOf(fake.queries[0], "delete")).toHaveLength(0);
    client = fakeSupabase({ push_subscriptions: [{ data: [], error: null }] }).client;
    expect(await pushStatusAction(ENDPOINT)).toEqual({ ok: true, subscribed: false });
  });

  it("an invalid endpoint is simply not subscribed; errors are generic", async () => {
    expect(await pushStatusAction("https://evil.example/x")).toEqual({ ok: true, subscribed: false });
    client = fakeSupabase({ push_subscriptions: [{ data: null, error: { code: "XX000" } }] }).client;
    expect(await pushStatusAction(ENDPOINT)).toEqual({ ok: false, message: PUSH_MESSAGES.statusFailed });
  });
});

describe("sendTestPushAction", () => {
  it("fails safe without VAPID config", async () => {
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    expect(await sendTestPushAction()).toEqual({ ok: false, message: PUSH_MESSAGES.notConfigured });
  });

  it("uses the session's user for the subscription lookup", async () => {
    const fake = fakeSupabase({ push_subscriptions: [{ data: [], error: null }] });
    client = fake.client;
    expect(await sendTestPushAction()).toEqual({ ok: false, message: PUSH_MESSAGES.noSubscription });
    expect(callsOf(fake.queries[0], "eq")).toEqual([["user_id", USER]]);
  });
});
