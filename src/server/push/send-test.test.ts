import { describe, expect, it, mock, spyOn } from "bun:test";
import { callsOf, fakeSupabase } from "@/server/testing/fake-supabase";

mock.module("server-only", () => ({}));
const { sendTestPush } = await import("./send-test");
const { PUSH_MESSAGES } = await import("./constants/messages");
const { TEST_PUSH_PAYLOAD } = await import("./constants/test-push");
type Outcome = Awaited<ReturnType<typeof import("./web-push").sendPush>>;

const USER = "11111111-1111-4111-8111-111111111111";
const vapid = { subject: "mailto:no-reply@example.test", publicKey: "pub", privateKey: "priv" };
const row = (n: number) => ({
  id: `sub-${n}`,
  endpoint: `https://web.push.apple.com/fake-${n}`,
  p256dh: "p",
  auth: "a",
});

function setup(opts: {
  rows?: unknown[];
  listError?: unknown;
  claim?: unknown;
  claimError?: unknown;
  outcomes?: Outcome[];
}) {
  const { client, queries, rpcs } = fakeSupabase({
    push_subscriptions: [{ data: opts.listError ? null : (opts.rows ?? []), error: opts.listError ?? null }],
    "rpc:claim_push_test_send": [{ data: opts.claim ?? true, error: opts.claimError ?? null }],
  });
  const outcomes = [...(opts.outcomes ?? [])];
  const send = mock(async () => outcomes.shift() ?? ({ status: "sent" } as Outcome));
  return { client, queries, rpcs, send };
}

describe("sendTestPush", () => {
  it("fails safe without VAPID config: nothing read, claimed or sent", async () => {
    const { client, queries, rpcs, send } = setup({ rows: [row(1)] });
    expect(await sendTestPush({ supabase: client, userId: USER, vapid: null, send })).toEqual({
      ok: false,
      message: PUSH_MESSAGES.notConfigured,
    });
    expect(queries).toHaveLength(0);
    expect(rpcs).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("reads only the caller's own subscriptions (explicit filter on top of RLS)", async () => {
    const { client, queries, send } = setup({ rows: [row(1)] });
    await sendTestPush({ supabase: client, userId: USER, vapid, send });
    expect(callsOf(queries[0], "eq")).toEqual([["user_id", USER]]);
    expect(callsOf(queries[0], "limit")).toEqual([[10]]);
  });

  it("asks to activate first when the user has no subscription (no claim used)", async () => {
    const { client, rpcs, send } = setup({ rows: [] });
    expect(await sendTestPush({ supabase: client, userId: USER, vapid, send })).toEqual({
      ok: false,
      message: PUSH_MESSAGES.noSubscription,
    });
    expect(rpcs).toHaveLength(0);
  });

  it("refuses a second test within a minute (server-side claim) without sending", async () => {
    const { client, send } = setup({ rows: [row(1)], claim: false });
    expect(await sendTestPush({ supabase: client, userId: USER, vapid, send })).toEqual({
      ok: false,
      message: PUSH_MESSAGES.rateLimited,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("database errors give a generic message", async () => {
    let s = setup({ listError: { code: "XX000" } });
    expect((await sendTestPush({ supabase: s.client, userId: USER, vapid, send: s.send })).ok).toBe(false);
    s = setup({ rows: [row(1)], claimError: { code: "42501" } });
    expect(await sendTestPush({ supabase: s.client, userId: USER, vapid, send: s.send })).toEqual({
      ok: false,
      message: PUSH_MESSAGES.testFailed,
    });
    expect(s.send).not.toHaveBeenCalled();
  });

  it("sends the fixed payload to each subscription with the VAPID config", async () => {
    const { client, rpcs, send } = setup({ rows: [row(1), row(2)] });
    expect(await sendTestPush({ supabase: client, userId: USER, vapid, send })).toEqual({
      ok: true,
      message: PUSH_MESSAGES.testSent,
    });
    expect(rpcs.map((r) => r.fn)).toEqual(["claim_push_test_send"]);
    expect(send.mock.calls).toEqual([
      [{ id: "sub-1", endpoint: row(1).endpoint, keys: { p256dh: "p", auth: "a" } }, TEST_PUSH_PAYLOAD, vapid],
      [{ id: "sub-2", endpoint: row(2).endpoint, keys: { p256dh: "p", auth: "a" } }, TEST_PUSH_PAYLOAD, vapid],
    ] as never);
  });

  it("deletes a subscription the push service reports gone (404/410), own rows only", async () => {
    const { client, queries, send } = setup({
      rows: [row(1), row(2)],
      outcomes: [{ status: "gone" }, { status: "sent" }],
    });
    expect((await sendTestPush({ supabase: client, userId: USER, vapid, send })).ok).toBe(true);
    const deletes = queries.filter((q) => callsOf(q, "delete").length > 0);
    expect(deletes).toHaveLength(1);
    expect(callsOf(deletes[0], "eq")).toEqual([
      ["user_id", USER],
      ["id", "sub-1"],
    ]);
  });

  it("all gone: tells the user to re-activate", async () => {
    const { client, send } = setup({ rows: [row(1)], outcomes: [{ status: "gone" }] });
    expect(await sendTestPush({ supabase: client, userId: USER, vapid, send })).toEqual({
      ok: false,
      message: PUSH_MESSAGES.testGone,
    });
  });

  it("failures log only the short code", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { client, send } = setup({ rows: [row(1)], outcomes: [{ status: "failed", code: "http_503" }] });
    expect(await sendTestPush({ supabase: client, userId: USER, vapid, send })).toEqual({
      ok: false,
      message: PUSH_MESSAGES.testFailed,
    });
    expect(warn).toHaveBeenCalledWith("push/test: send failed (http_503)");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("web.push.apple.com");
    warn.mockRestore();
  });

  it("a failed delete of a gone subscription is logged without details", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { client } = fakeSupabase({
      push_subscriptions: [
        { data: [row(1)], error: null },
        { data: null, error: { code: "42501" } },
      ],
      "rpc:claim_push_test_send": [{ data: true, error: null }],
    });
    const send = mock(async () => ({ status: "gone" }) as Outcome);
    await sendTestPush({ supabase: client, userId: USER, vapid, send });
    expect(warn).toHaveBeenCalledWith("push/test: could not delete an expired subscription");
    warn.mockRestore();
  });

  it("re-validates each stored endpoint: outside the allowlist it is never sent to (SSRF, F4)", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const bad = { ...row(2), endpoint: "https://169.254.169.254/latest/meta-data" };
    const { client, send } = setup({ rows: [bad, row(1)] });
    expect(await sendTestPush({ supabase: client, userId: USER, vapid, send })).toEqual({
      ok: true,
      message: PUSH_MESSAGES.testSent,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as unknown[])[0]).toMatchObject({ id: "sub-1" });
    expect(warn).toHaveBeenCalledWith("push/test: send failed (invalid_endpoint)");
    warn.mockRestore();
  });

  it("only invalid endpoints: nothing is sent and the user gets the generic failure", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { client, send } = setup({ rows: [{ ...row(1), endpoint: "https://evil.example/x" }] });
    expect(await sendTestPush({ supabase: client, userId: USER, vapid, send })).toEqual({
      ok: false,
      message: PUSH_MESSAGES.testFailed,
    });
    expect(send).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("sends to all devices in parallel (all started before any finishes)", async () => {
    const { client } = setup({ rows: [row(1), row(2), row(3)] });
    let started = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = mock(async () => {
      started += 1;
      if (started === 3) release();
      await gate;
      return { status: "sent" } as Outcome;
    });
    expect((await sendTestPush({ supabase: client, userId: USER, vapid, send })).ok).toBe(true);
    expect(started).toBe(3);
  });

  it("an overall deadline bounds a hanging push service", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { client } = setup({ rows: [row(1), row(2)] });
    let call = 0;
    const send = mock(async () => {
      call += 1;
      if (call === 1) return { status: "sent" } as Outcome;
      return new Promise<Outcome>(() => {}); // never settles
    });
    const started = performance.now();
    expect(await sendTestPush({ supabase: client, userId: USER, vapid, send, deadlineMs: 30 })).toEqual({
      ok: true,
      message: PUSH_MESSAGES.testSent,
    });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(warn).toHaveBeenCalledWith("push/test: send failed (deadline)");
    warn.mockRestore();
  });

  it("the default overall deadline is 15 s", async () => {
    const { TEST_SEND_DEADLINE_MS } = await import("./constants/test-push");
    expect(TEST_SEND_DEADLINE_MS).toBe(15_000);
  });
});
