import { describe, expect, it, mock, spyOn } from "bun:test";
import type { PushPayload, PushSendOptions, PushSendOutcome, PushTarget } from "@/server/push/web-push";
import { FakeJobDb } from "./testing/fake-job-db";
import {
  dueRow,
  NOW,
  oilRule,
  RULE_OIL,
  RULE_SOAT,
  SERVICE_1,
  SERVICE_3,
  soatRule,
  USER_A,
  USER_B,
  VEHICLE_1,
  VEHICLE_2,
} from "./testing/fixtures";

mock.module("server-only", () => ({}));
const { classifyGroupFailure, runNotificationsJob } = await import("./run");

const vapid = { subject: "mailto:no-reply@example.test", publicKey: "pub", privateKey: "priv" };
const ENDPOINT_1 = "https://web.push.apple.com/fake-capability-device-1";
const ENDPOINT_2 = "https://fcm.googleapis.com/fcm/send/fake-capability-device-2";
const SECRET_LIKE = "fake-test-only-job-secret-not-real-000000";

const sub = (id: string, userId: string, endpoint: string) => ({
  id,
  user_id: userId,
  endpoint,
  p256dh: "p",
  auth: "a",
});

interface Sent {
  target: PushTarget;
  payload: PushPayload;
  options: PushSendOptions | undefined;
}

/** Sender faked at its boundary: outcomes per endpoint (default: sent). */
function fakeSender(outcomes: Record<string, PushSendOutcome | "hang"> = {}) {
  const sent: Sent[] = [];
  const send = mock(async (target: PushTarget, payload: PushPayload, _vapid: unknown, options?: PushSendOptions) => {
    sent.push({ target, payload, options });
    const outcome = outcomes[target.endpoint] ?? { status: "sent" };
    if (outcome === "hang") return new Promise<PushSendOutcome>(() => {});
    return outcome;
  });
  return { send, sent };
}

function captureLog() {
  const lines: string[] = [];
  return { lines, log: { info: (l: string) => lines.push(l), warn: (l: string) => lines.push(l) } };
}

/** User A: Carro (oil, 200 km left → soon) and Moto (SOAT, 7 days → very_soon); one device. */
function standardDb() {
  const db = new FakeJobDb();
  db.rows = [
    dueRow({ rules: [oilRule()] }),
    dueRow({
      vehicle_id: VEHICLE_2,
      vehicle_alias: "Moto de prueba",
      rules: [soatRule("2026-12-24")],
      readings: [{ date: "2026-12-12", km: 3_000 }],
    }),
  ];
  db.subscriptions = [sub("sub-1", USER_A, ENDPOINT_1)];
  return db;
}

function run(db: FakeJobDb, send: ReturnType<typeof fakeSender>["send"], extra: Record<string, unknown> = {}) {
  const { log, lines } = captureLog();
  return {
    lines,
    result: runNotificationsJob({ db, vapid, send, now: () => NOW, log, runId: "exec-1", ...extra }),
  };
}

const statuses = (db: FakeJobDb) => [...db.log.values()].map((r) => [r.subjectId, r.stage, r.status, r.code]);

describe("runNotificationsJob", () => {
  it("stage → reserve → one grouped push per user → mark sent (Q16)", async () => {
    const db = standardDb();
    const { send, sent } = fakeSender();
    const { result } = run(db, send);
    const summary = await result;

    expect(db.callsOf("reserve")).toEqual([
      [expect.objectContaining({ userId: USER_A, subjectId: RULE_OIL, stage: "soon", cycleKey: SERVICE_1 })],
      [expect.objectContaining({ userId: USER_A, subjectId: RULE_SOAT, stage: "very_soon" })],
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0].target).toEqual({ endpoint: ENDPOINT_1, keys: { p256dh: "p", auth: "a" } });
    expect(sent[0].payload).toMatchObject({
      title: "2 avisos de mantenimiento",
      body: "Moto de prueba — SOAT: vence en 7 días\nCarro de prueba — Cambio de aceite: próximo",
      url: "/panel",
    });
    expect(sent[0].options).toEqual({ ttlSeconds: 86_400, topic: sent[0].payload.tag });
    expect(statuses(db)).toEqual([
      [RULE_OIL, "soon", "sent", null],
      [RULE_SOAT, "very_soon", "sent", null],
    ]);
    expect(db.callsOf("touchSubscription")).toEqual([["sub-1"]]);
    expect(db.callsOf("purgeOldLog")).toHaveLength(1);
    expect(summary).toMatchObject({
      status: "ok",
      reserved: 2,
      usersNotified: 1,
      notificationsSent: 2,
      alreadyHandled: 0,
      pages: 1,
    });
  });

  it("a second run with the same data sends nothing (already handled)", async () => {
    const db = standardDb();
    const { send, sent } = fakeSender();
    await run(db, send).result;
    const second = await run(db, send).result;
    expect(sent).toHaveLength(1);
    expect(second).toMatchObject({ status: "ok", reserved: 0, alreadyHandled: 2, usersNotified: 0 });
    expect(db.callsOf("subscriptionsFor")).toHaveLength(1);
  });

  it("a new service (new cycle) notifies again", async () => {
    const db = standardDb();
    const { send, sent } = fakeSender();
    await run(db, send).result;
    db.rows[0] = dueRow({
      rules: [
        oilRule({
          baseline: {
            service_id: SERVICE_3,
            service_date: "2026-06-01",
            km: 9_900,
            expires_on: null,
            is_approximate: false,
          },
        }),
      ],
    });
    const second = await run(db, send).result;
    expect(second.reserved).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1].payload.title).toBe("1 aviso de mantenimiento");
    expect(sent[1].payload.url).toBe(`/panel/vehiculos/${VEHICLE_1}`);
  });

  it("sends each user their own group, to all of their devices", async () => {
    const db = standardDb();
    db.rows.push(dueRow({ user_id: USER_B, rules: [oilRule()] }));
    db.subscriptions.push(sub("sub-2", USER_B, ENDPOINT_2), sub("sub-3", USER_A, ENDPOINT_2.replace("2", "3")));
    const { send, sent } = fakeSender();
    // Same subject for two members: the log key (subject, stage, cycle) lets only the first through
    // until shared accounts extend it (017b note); user B's row is "already handled".
    const summary = await run(db, send).result;
    expect(sent.map((s) => s.target.endpoint).sort()).toEqual([ENDPOINT_1, ENDPOINT_2.replace("2", "3")].sort());
    expect(summary.alreadyHandled).toBe(1);
  });

  describe("retries (§3b)", () => {
    it("resends a claimed row whose stage and cycle are still current, in the same grouped push", async () => {
      const db = standardDb();
      const retryId = db.seed({
        userId: USER_A,
        subjectId: RULE_OIL,
        stage: "soon",
        cycleKey: SERVICE_1,
        status: "failed",
        attempts: 1,
      });
      db.claimable = [retryId];
      const { send, sent } = fakeSender();
      const summary = await run(db, send).result;
      expect(summary).toMatchObject({ retriesClaimed: 1, retriesResent: 1, reserved: 1, notificationsSent: 2 });
      // The retried key is not reserved again.
      expect(db.callsOf("reserve").map(([i]) => (i as { subjectId: string }).subjectId)).toEqual([RULE_SOAT]);
      expect(sent).toHaveLength(1);
      expect(db.log.get(retryId)?.status).toBe("sent");
    });

    it("marks obsolete a retry whose cycle changed, whose stage moved on, or whose subject is gone", async () => {
      const db = standardDb();
      const oldCycle = db.seed({
        userId: USER_A,
        subjectId: RULE_OIL,
        stage: "soon",
        cycleKey: "old-service",
        status: "failed",
        attempts: 1,
      });
      const otherStage = db.seed({
        userId: USER_A,
        subjectId: RULE_SOAT,
        stage: "soon",
        cycleKey: "77777777-7777-4777-8777-777777777777",
        status: "failed",
        attempts: 2,
      });
      const gone = db.seed({
        userId: USER_A,
        subjectId: "99999999-9999-4999-8999-999999999999",
        stage: "overdue",
        cycleKey: "none",
        status: "pending",
        attempts: 1,
      });
      db.claimable = [oldCycle, otherStage, gone];
      const { send } = fakeSender();
      const summary = await run(db, send).result;
      expect(summary).toMatchObject({ retriesClaimed: 3, obsolete: 3, retriesResent: 0, reserved: 2 });
      for (const id of [oldCycle, otherStage, gone]) expect(db.log.get(id)?.status).toBe("obsolete");
    });

    it("leaves a retry pending when the run could not read every page", async () => {
      const db = standardDb();
      const id = db.seed({
        userId: USER_A,
        subjectId: RULE_SOAT,
        stage: "very_soon",
        cycleKey: "77777777-7777-4777-8777-777777777777",
        status: "failed",
        attempts: 1,
      });
      db.claimable = [id];
      const { send } = fakeSender();
      // One vehicle per page and one page only: the SOAT vehicle (VEHICLE_2) is never read.
      const summary = await run(db, send, { pageSize: 1, maxPages: 1 }).result;
      expect(summary).toMatchObject({ status: "partial", reason: "due_inputs_incomplete", retriesUnchecked: 1 });
      expect(db.log.get(id)?.status).toBe("pending");
    });

    it("an email row (017e) is not sent by this job: marked failed with a short code", async () => {
      const db = standardDb();
      const id = db.seed({
        userId: USER_A,
        subjectId: RULE_OIL,
        stage: "soon",
        cycleKey: SERVICE_1,
        status: "failed",
        attempts: 1,
      });
      db.claimable = [id];
      const original = db.claimRetries.bind(db);
      db.claimRetries = async (limit: number) => {
        const result = await original(limit);
        return result.ok ? { ok: true, value: result.value.map((r) => ({ ...r, channel: "email" as const })) } : result;
      };
      const { send } = fakeSender();
      await run(db, send).result;
      expect(db.callsOf("markFailed")).toContainEqual([id, "channel_unsupported", false]);
    });
  });

  it("invalid rows make the data incomplete: a missing subject's retry stays pending (review F4)", async () => {
    const db = standardDb();
    db.invalidPerPage = 1;
    const id = db.seed({
      userId: USER_A,
      subjectId: "99999999-9999-4999-8999-999999999999",
      stage: "overdue",
      cycleKey: "none",
      status: "failed",
      attempts: 1,
    });
    db.claimable = [id];
    const summary = await run(db, fakeSender().send).result;
    expect(db.log.get(id)?.status).toBe("pending");
    expect(summary).toMatchObject({
      status: "partial",
      reason: "invalid_rows",
      retriesUnchecked: 1,
      obsolete: 0,
      deferredAttemptBurned: 1,
    });
  });

  describe("send outcomes", () => {
    it("404/410 deletes that device; another device's success still marks the rows sent", async () => {
      const db = standardDb();
      db.subscriptions.push(sub("sub-2", USER_A, ENDPOINT_2));
      const { send } = fakeSender({ [ENDPOINT_1]: { status: "gone" } });
      const summary = await run(db, send).result;
      expect(db.callsOf("deleteSubscription")).toEqual([["sub-1"]]);
      expect(db.callsOf("touchSubscription")).toEqual([["sub-2"]]);
      expect(summary).toMatchObject({ devicesGone: 1, notificationsSent: 2 });
    });

    it("all devices gone → permanent failure (gave_up), subscriptions deleted", async () => {
      const db = standardDb();
      const { send } = fakeSender({ [ENDPOINT_1]: { status: "gone" } });
      await run(db, send).result;
      expect(statuses(db).map((s) => [s[2], s[3]])).toEqual([
        ["gave_up", "push_gone"],
        ["gave_up", "push_gone"],
      ]);
      expect(db.subscriptions).toEqual([]);
    });

    it("temporary errors (5xx, 429, timeout) are retried; 400/413 are permanent", async () => {
      for (const [code, status] of [
        ["http_500", "failed"],
        ["http_429", "failed"],
        ["timeout", "failed"],
        ["http_400", "gave_up"],
        ["http_413", "gave_up"],
      ] as const) {
        const db = standardDb();
        const { send } = fakeSender({ [ENDPOINT_1]: { status: "failed", code } });
        const summary = await run(db, send).result;
        expect(statuses(db).map((s) => [s[2], s[3]])).toEqual([
          [status, code],
          [status, code],
        ]);
        expect(summary).toMatchObject({ usersFailed: 1, notificationsFailed: 2, status: "ok" });
      }
    });

    it("a user without devices left gives up with no_subscription", async () => {
      const db = standardDb();
      db.subscriptions = [];
      const { send, sent } = fakeSender();
      await run(db, send).result;
      expect(sent).toEqual([]);
      expect(db.callsOf("markFailed").map((c) => c.slice(1))).toEqual([
        ["no_subscription", true],
        ["no_subscription", true],
      ]);
    });

    it("an endpoint outside the push-host allowlist is never contacted (SSRF guard)", async () => {
      const db = standardDb();
      db.subscriptions = [sub("sub-x", USER_A, "https://169.254.169.254/latest/meta-data")];
      const { send, sent } = fakeSender();
      await run(db, send).result;
      expect(sent).toEqual([]);
      expect(db.callsOf("markFailed").map((c) => c.slice(1))).toEqual([
        ["invalid_endpoint", true],
        ["invalid_endpoint", true],
      ]);
    });

    it("a hanging push service is cut by the per-user deadline and retried next run", async () => {
      const db = standardDb();
      const { send } = fakeSender({ [ENDPOINT_1]: "hang" });
      const started = performance.now();
      const summary = await run(db, send, { userDeadlineMs: 20 }).result;
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(statuses(db).map((s) => [s[2], s[3]])).toEqual([
        ["failed", "deadline"],
        ["failed", "deadline"],
      ]);
      expect(summary.usersFailed).toBe(1);
    });
  });

  describe("time budget", () => {
    it("stops before sending when the budget is spent: rows stay pending for the lease/next run", async () => {
      const db = standardDb();
      let t = 0;
      const { send, sent } = fakeSender();
      // Every clock read advances 1 s; with a 6 s budget the run reserves but cannot send.
      const summary = await run(db, send, { clock: () => (t += 1_000), budgetMs: 6_000 }).result;
      expect(sent).toEqual([]);
      expect(summary.status).toBe("partial");
      expect(summary.reason).toBe("time_budget");
      for (const row of db.log.values()) expect(row.status).toBe("pending");
    });

    it("budget spent before sending: groups are deferred and burned retry attempts are counted and logged (F3)", async () => {
      const db = standardDb();
      const retryId = db.seed({
        userId: USER_A,
        subjectId: RULE_OIL,
        stage: "soon",
        cycleKey: SERVICE_1,
        status: "failed",
        attempts: 1,
      });
      db.claimable = [retryId];
      let t = 0;
      const { send, sent } = fakeSender();
      const { lines, result } = run(db, send, { clock: () => (t += 1_000), budgetMs: 6_000 });
      const summary = await result;
      expect(sent).toEqual([]);
      expect(summary).toMatchObject({
        status: "partial",
        reason: "time_budget",
        retriesResent: 1,
        deferred: 1,
        deferredAttemptBurned: 1,
      });
      expect(db.log.get(retryId)?.status).toBe("pending");
      expect(lines).toContain("notifications/job: deferred_attempt_burned=1");
      expect(lines.at(-1)).toContain('"deferred":1');
    });

    it("users are sent in a bounded parallel pool (at most SEND_CONCURRENCY at once)", async () => {
      const { SEND_CONCURRENCY } = await import("./constants/job");
      const db = new FakeJobDb();
      const users = Array.from({ length: 7 }, (_, i) => `0000000${i}-0000-4000-8000-000000000000`);
      const vehicles = users.map((_, i) => `1000000${i}-0000-4000-8000-000000000000`);
      const rules = users.map((_, i) => `2000000${i}-0000-4000-8000-000000000000`);
      db.rows = users.map((u, i) =>
        dueRow({ user_id: u, vehicle_id: vehicles[i], rules: [oilRule({ rule_id: rules[i] })] }),
      );
      db.subscriptions = users.map((u, i) => sub(`sub-${i}`, u, `https://web.push.apple.com/fake-${i}`));
      let inFlight = 0;
      let maxInFlight = 0;
      const send = mock(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Bun.sleep(5);
        inFlight -= 1;
        return { status: "sent" } as PushSendOutcome;
      });
      const summary = await run(db, send).result;
      expect(summary).toMatchObject({ status: "ok", usersNotified: 7, deferred: 0 });
      expect(maxInFlight).toBe(SEND_CONCURRENCY);
    });

    it("the default budget and per-user deadline stay below maxDuration", async () => {
      const job = await import("./constants/job");
      expect(job.JOB_TIME_BUDGET_MS + job.USER_SEND_DEADLINE_MS).toBeLessThanOrEqual(
        job.JOB_MAX_DURATION_SECONDS * 1_000,
      );
      expect(job.JOB_TIME_BUDGET_MS).toBeLessThan(job.JOB_MAX_DURATION_SECONDS * 1_000);
      expect(job.USER_SEND_DEADLINE_MS).toBeLessThan(job.JOB_TIME_BUDGET_MS);
    });

    it("the route's maxDuration literal matches the constant", async () => {
      const source = await Bun.file(`${import.meta.dir}/../../app/api/jobs/notifications-daily/route.ts`).text();
      const { JOB_MAX_DURATION_SECONDS } = await import("./constants/job");
      expect(source).toContain(`export const maxDuration = ${JOB_MAX_DURATION_SECONDS};`);
    });
  });

  describe("database failures", () => {
    it("a rejected job secret stops the run before anything is reserved or sent", async () => {
      const db = standardDb();
      db.fail.claimRetries = "denied";
      const { send, sent } = fakeSender();
      const summary = await run(db, send).result;
      expect(summary).toMatchObject({ status: "failed", reason: "job_secret_rejected" });
      expect(db.callsOf("dueInputs")).toEqual([]);
      expect(sent).toEqual([]);
    });

    it("denied on due_inputs is fatal too", async () => {
      const db = standardDb();
      db.fail.dueInputs = "denied";
      const summary = await run(db, fakeSender().send).result;
      expect(summary).toMatchObject({ status: "failed", reason: "job_secret_rejected" });
    });

    it("a failed retry claim does not block new notices", async () => {
      const db = standardDb();
      db.fail.claimRetries = "rpc_error";
      const { send, sent } = fakeSender();
      const summary = await run(db, send).result;
      expect(sent).toHaveLength(1);
      expect(summary).toMatchObject({ status: "partial", reason: "retry_claim_failed", dbErrors: 1 });
    });

    it("a failed page read is partial: retries without fresh data stay pending", async () => {
      const db = standardDb();
      db.fail.dueInputs = "rpc_error";
      const summary = await run(db, fakeSender().send).result;
      expect(summary).toMatchObject({ status: "partial", reason: "due_inputs_incomplete", reserved: 0 });
    });

    it("reserve errors are counted and skipped", async () => {
      const db = standardDb();
      db.fail.reserve = "rpc_error";
      const { send, sent } = fakeSender();
      const summary = await run(db, send).result;
      expect(sent).toEqual([]);
      expect(summary).toMatchObject({ status: "partial", reason: "db_errors", dbErrors: 2 });
    });

    it("without the device list nothing is sent and the users are deferred", async () => {
      const db = standardDb();
      db.fail.subscriptionsFor = "rpc_error";
      const { send, sent } = fakeSender();
      const summary = await run(db, send).result;
      expect(sent).toEqual([]);
      expect(summary).toMatchObject({ status: "partial", reason: "subscriptions_failed", deferred: 1 });
    });

    it("an unexpected exception ends the run as failed with the error name only", async () => {
      const db = standardDb();
      db.throwIn = "reserve";
      const { lines, result } = run(db, fakeSender().send);
      expect(await result).toMatchObject({ status: "failed", reason: "unexpected_typeerror" });
      expect(lines.join("\n")).not.toContain("private detail");
    });
  });

  it("logs one summary line with counts and short codes only (no ids, endpoints, aliases or secrets)", async () => {
    const db = standardDb();
    db.subscriptions.push(sub("sub-2", USER_A, ENDPOINT_2));
    const { send } = fakeSender({ [ENDPOINT_2]: { status: "failed", code: "http_500" } });
    const { lines, result } = run(db, send);
    await result;
    expect(lines).toHaveLength(1);
    const [prefix, json] = [lines[0].slice(0, lines[0].indexOf(" ")), lines[0].slice(lines[0].indexOf(" ") + 1)];
    expect(prefix).toBe("notifications/job:");
    expect(JSON.parse(json)).toMatchObject({ runId: "exec-1", status: "ok", notificationsSent: 2 });
    const text = lines.join("\n");
    for (const secret of [
      USER_A,
      VEHICLE_1,
      VEHICLE_2,
      RULE_OIL,
      RULE_SOAT,
      SERVICE_1,
      ENDPOINT_1,
      ENDPOINT_2,
      "fake-capability",
      "Carro de prueba",
      "Moto de prueba",
      "Cambio de aceite",
      SECRET_LIKE,
      "@",
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe("runNotificationsJob defaults", () => {
  it("uses the real clock, today's date and console logging when nothing is injected", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const db = new FakeJobDb();
      expect(await runNotificationsJob({ db, vapid, send: fakeSender().send })).toMatchObject({ status: "ok" });
      expect(info).toHaveBeenCalledTimes(1);
      db.fail.claimRetries = "denied";
      await runNotificationsJob({ db, vapid, send: fakeSender().send });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('"reason":"job_secret_rejected"');
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });
});

describe("classifyGroupFailure", () => {
  it("no devices → no_subscription (permanent)", () => {
    expect(classifyGroupFailure([], 0)).toEqual({ code: "no_subscription", permanent: true });
  });

  it("only gone devices → push_gone (permanent)", () => {
    expect(classifyGroupFailure([{ status: "gone" }], 1)).toEqual({ code: "push_gone", permanent: true });
  });

  it("any temporary failure wins over permanent ones", () => {
    expect(
      classifyGroupFailure(
        [
          { status: "failed", code: "http_400" },
          { status: "failed", code: "timeout" },
        ],
        2,
      ),
    ).toEqual({ code: "timeout", permanent: false });
  });

  it("an unexpected code shape is normalized to send_error", () => {
    expect(classifyGroupFailure([{ status: "failed", code: "Bad Code: https://x" }], 1)).toEqual({
      code: "send_error",
      permanent: false,
    });
  });
});
