import { describe, expect, it, mock } from "bun:test";
import { fakeSupabase } from "@/server/testing/fake-supabase";
import { dueRow, oilRule, RULE_OIL, SERVICE_1, USER_A, VEHICLE_1, VEHICLE_2 } from "./testing/fixtures";

mock.module("server-only", () => ({}));
const { createJobDb } = await import("./job-db");

const SECRET = "fake-test-only-job-secret-not-real-000000";
const LOG_ID = "12121212-1212-4212-8212-121212121212";

describe("createJobDb", () => {
  it("calls only the notifications_* functions, always with the job secret", async () => {
    const { client, rpcs } = fakeSupabase({
      "rpc:notifications_reserve": [{ data: LOG_ID, error: null }],
      "rpc:notifications_claim_retries": [{ data: [], error: null }],
      "rpc:notifications_mark_sent": [{ data: true, error: null }],
      "rpc:notifications_mark_failed": [{ data: "failed", error: null }],
      "rpc:notifications_mark_obsolete": [{ data: false, error: null }],
      "rpc:notifications_subscriptions_for": [{ data: [], error: null }],
      "rpc:notifications_delete_subscription": [{ data: true, error: null }],
      "rpc:notifications_touch_subscription": [{ data: true, error: null }],
      "rpc:notifications_purge_old_log": [{ data: 3, error: null }],
    });
    const db = createJobDb(client, SECRET);
    const key = { userId: USER_A, subjectId: RULE_OIL, stage: "soon" as const, cycleKey: SERVICE_1 };
    expect(await db.reserve(key)).toEqual({ ok: true, value: LOG_ID });
    expect(await db.claimRetries(200)).toEqual({ ok: true, value: [] });
    expect(await db.markSent(LOG_ID)).toEqual({ ok: true, value: true });
    expect(await db.markFailed(LOG_ID, "http_500", false)).toEqual({ ok: true, value: "failed" });
    expect(await db.markObsolete(LOG_ID)).toEqual({ ok: true, value: false });
    expect(await db.subscriptionsFor([USER_A])).toEqual({ ok: true, value: [] });
    expect(await db.deleteSubscription(LOG_ID)).toEqual({ ok: true, value: true });
    expect(await db.touchSubscription(LOG_ID)).toEqual({ ok: true, value: true });
    expect(await db.purgeOldLog()).toEqual({ ok: true, value: 3 });

    expect(rpcs.every((r) => r.fn.startsWith("notifications_"))).toBe(true);
    expect(rpcs.every((r) => (r.args as { p_secret: string }).p_secret === SECRET)).toBe(true);
    expect(rpcs[0].args).toEqual({
      p_secret: SECRET,
      p_user_id: USER_A,
      p_subject_id: RULE_OIL,
      p_stage: "soon",
      p_cycle_key: SERVICE_1,
      p_channel: "push",
    });
    expect(rpcs[3].args).toEqual({ p_secret: SECRET, p_id: LOG_ID, p_code: "http_500", p_permanent: false });
  });

  it("reserve: null means already handled", async () => {
    const { client } = fakeSupabase({ "rpc:notifications_reserve": [{ data: null, error: null }] });
    const result = await createJobDb(client, SECRET).reserve({
      userId: USER_A,
      subjectId: RULE_OIL,
      stage: "overdue",
      cycleKey: "none",
    });
    expect(result).toEqual({ ok: true, value: null });
  });

  it("maps 42501 to denied and other errors to rpc_error (never the message)", async () => {
    const { client } = fakeSupabase({
      "rpc:notifications_claim_retries": [{ data: null, error: { code: "42501", message: "denied" } }],
      "rpc:notifications_mark_sent": [{ data: null, error: { code: "22023", message: "invalid_input p_id" } }],
      "rpc:notifications_due_inputs": [
        { data: null, error: { code: "42501" } },
        { data: null, error: { code: "57014" } },
      ],
    });
    const db = createJobDb(client, SECRET);
    expect(await db.claimRetries(1)).toEqual({ ok: false, code: "denied" });
    expect(await db.markSent(LOG_ID)).toEqual({ ok: false, code: "rpc_error" });
    expect(await db.dueInputs(100, null)).toEqual({ ok: false, code: "denied" });
    expect(await db.dueInputs(100, null)).toEqual({ ok: false, code: "rpc_error" });
  });

  it("rejects unexpected response shapes", async () => {
    const { client } = fakeSupabase({
      "rpc:notifications_reserve": [{ data: "not-a-uuid", error: null }],
      "rpc:notifications_claim_retries": [{ data: [{ id: LOG_ID }], error: null }],
      "rpc:notifications_due_inputs": [{ data: { rows: [] }, error: null }],
    });
    const db = createJobDb(client, SECRET);
    const key = { userId: USER_A, subjectId: RULE_OIL, stage: "soon" as const, cycleKey: SERVICE_1 };
    expect(await db.reserve(key)).toEqual({ ok: false, code: "bad_response" });
    expect(await db.claimRetries(1)).toEqual({ ok: false, code: "bad_response" });
    expect(await db.dueInputs(100, null)).toEqual({ ok: false, code: "bad_response" });
  });

  it("dueInputs: validates each row, counts invalid ones and pages by the last vehicle id", async () => {
    const good = dueRow({ rules: [oilRule()] });
    const bad = { ...dueRow({ vehicle_id: VEHICLE_2 }), readings: [{ date: "17/12/2026", km: -1 }] };
    const { client, rpcs } = fakeSupabase({
      "rpc:notifications_due_inputs": [
        { data: [good, bad, null], error: null },
        { data: [], error: null },
      ],
    });
    const db = createJobDb(client, SECRET);
    expect(await db.dueInputs(100, null)).toEqual({
      ok: true,
      value: { rows: [good], invalid: 2, vehicles: 2, lastVehicleId: VEHICLE_2 },
    });
    expect(await db.dueInputs(100, VEHICLE_2)).toEqual({
      ok: true,
      value: { rows: [], invalid: 0, vehicles: 0, lastVehicleId: null },
    });
    expect(rpcs.map((r) => r.args)).toEqual([
      { p_secret: SECRET, p_limit: 100, p_after: null },
      { p_secret: SECRET, p_limit: 100, p_after: VEHICLE_2 },
    ]);
    expect(VEHICLE_1).not.toBe(VEHICLE_2);
  });
});
