import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { PushPayload, PushSendOutcome, PushTarget } from "@/server/push/web-push";

/**
 * Integration test of the daily job (task 017d) against the LOCAL Supabase stack only, with the real
 * `notifications_*` functions and the push sender faked at its boundary (no network, no real keys).
 * Run with: bun run test:integration (sets NOTIFICATIONS_IT=1 and the local URL/key).
 * Seeds synthetic users (example.test) through psql in the local container, stores the hash of an
 * obviously fake job secret, and removes everything it created afterwards.
 */
mock.module("server-only", () => ({}));
const { createJobDb } = await import("./job-db");
const { runNotificationsJob } = await import("./run");

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
const enabled = process.env.NOTIFICATIONS_IT === "1";
const CONTAINER = process.env.SUPABASE_DB_CONTAINER ?? "supabase_db_vehicle-maintenance-pwa";
const SECRET = "fake-test-only-integration-job-secret-not-real-0000";
const P256DH = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";
const vapid = { subject: "mailto:no-reply@example.test", publicKey: "pub", privateKey: "priv" };

function psql(sql: string): string {
  const proc = Bun.spawnSync(
    ["docker", "exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qtA"],
    { stdin: Buffer.from(sql) },
  );
  if (proc.exitCode !== 0) throw new Error(`psql failed: ${proc.stderr.toString().slice(0, 300)}`);
  return proc.stdout.toString().trim();
}

const asUser = (userId: string, sql: string) =>
  psql(`begin;
select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true);
set local role authenticated;
${sql}
commit;`);

const firstUuid = (out: string) => {
  const id = out.split("\n").find((l) => /^[0-9a-f-]{36}$/.test(l));
  if (!id) throw new Error("expected an id");
  return id;
};

interface Seeded {
  userId: string;
  accountId: string;
  vehicleId: string;
  oilRuleId: string;
  soatRuleId: string;
  endpoint: string;
}

/** A user with one car: oil 200 km from due (soon) and SOAT expiring in 7 days (very_soon), one device. */
function seedUser(label: string, created: Pick<Seeded, "userId" | "accountId">[]): Seeded {
  const userId = firstUuid(
    psql(`insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'job-it-' || gen_random_uuid() || '@example.test', '', now(), '{}', '{}', now(), now()) returning id;`),
  );
  const accountId = psql(`select account_id from public.account_members where user_id = '${userId}';`);
  // Registered for cleanup before anything else can fail.
  created.push({ userId, accountId });
  const vehicleId = firstUuid(
    asUser(userId, `select public.create_vehicle('${accountId}', 'car', 'Carro ${label}', 14800);`),
  );
  const oilRuleId = firstUuid(
    asUser(
      userId,
      `insert into public.maintenance_rules (account_id, vehicle_id, maintenance_type_id, interval_km)
       select '${accountId}', '${vehicleId}', id, 5000 from public.maintenance_types where code = 'oil_change' returning id;`,
    ),
  );
  const soatRuleId = firstUuid(
    asUser(
      userId,
      `insert into public.maintenance_rules (account_id, vehicle_id, maintenance_type_id)
       select '${accountId}', '${vehicleId}', id from public.maintenance_types where code = 'soat' returning id;`,
    ),
  );
  asUser(
    userId,
    `insert into public.service_records (account_id, vehicle_id, maintenance_type_id, service_date, km)
     select '${accountId}', '${vehicleId}', id, private.today_bogota() - 30, 10000 from public.maintenance_types where code = 'oil_change';
     insert into public.service_records (account_id, vehicle_id, maintenance_type_id, service_date, expires_on)
     select '${accountId}', '${vehicleId}', id, private.today_bogota() - 358, private.today_bogota() + 7
     from public.maintenance_types where code = 'soat';`,
  );
  const endpoint = `https://web.push.apple.com/job-it-${userId}`;
  asUser(
    userId,
    `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('${endpoint}', '${P256DH}', '${AUTH}');`,
  );
  return { userId, accountId, vehicleId, oilRuleId, soatRuleId, endpoint };
}

/** Sender faked at its boundary; records pushes per endpoint (default outcome: sent). */
function fakeSender(outcomes: Record<string, PushSendOutcome> = {}) {
  const pushes: { endpoint: string; payload: PushPayload }[] = [];
  const send = async (target: PushTarget, payload: PushPayload): Promise<PushSendOutcome> => {
    pushes.push({ endpoint: target.endpoint, payload });
    return outcomes[target.endpoint] ?? { status: "sent" };
  };
  return { send, pushes };
}

const silent = { info: () => {}, warn: () => {} };

function logRows(userId: string): { subject_id: string; stage: string; status: string }[] {
  const out =
    psql(`select coalesce(json_agg(json_build_object('subject_id', subject_id, 'stage', stage, 'status', status)
    order by created_at, stage), '[]') from public.notification_log where user_id = '${userId}';`);
  return JSON.parse(out);
}

const isLocal = (() => {
  try {
    return ["127.0.0.1", "localhost"].includes(new URL(URL_).hostname);
  } catch {
    return false;
  }
})();

describe.skipIf(!enabled)("daily job against local Supabase (017d)", () => {
  const created: Pick<Seeded, "userId" | "accountId">[] = [];
  let addedSecret = false;

  beforeAll(() => {
    // Never run against a hosted project.
    if (!isLocal || KEY === "") throw new Error("Integration test requires the LOCAL Supabase stack");
    addedSecret =
      psql(`with ins as (insert into private.job_secrets (secret_hash)
        values (extensions.digest(convert_to('${SECRET}', 'UTF8'), 'sha256')) on conflict do nothing returning 1)
        select exists (select 1 from ins);`) === "t";
  });

  afterAll(() => {
    if (created.length > 0) {
      const users = created.map((s) => `'${s.userId}'`).join(", ");
      const accounts = created.map((s) => `'${s.accountId}'`).join(", ");
      psql(`delete from public.accounts where id in (${accounts}); delete from auth.users where id in (${users});`);
    }
    if (addedSecret) {
      psql(
        `delete from private.job_secrets where secret_hash = extensions.digest(convert_to('${SECRET}', 'UTF8'), 'sha256');`,
      );
    }
  });

  const db = () =>
    createJobDb(createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } }), SECRET);
  const run = (send: ReturnType<typeof fakeSender>["send"]) =>
    runNotificationsJob({ db: db(), vapid, send, log: silent, runId: "it" });

  it("rejects a wrong secret before reading anything", async () => {
    const wrong = createJobDb(createClient(URL_, KEY, { auth: { persistSession: false } }), `${SECRET}-wrong`);
    const summary = await runNotificationsJob({ db: wrong, vapid, send: fakeSender().send, log: silent });
    expect(summary).toMatchObject({ status: "failed", reason: "job_secret_rejected" });
  });

  it("two consecutive runs send once; a new service starts a new cycle", async () => {
    const user = seedUser("IT1", created);
    const sender = fakeSender();
    const mine = () => sender.pushes.filter((p) => p.endpoint === user.endpoint);

    await run(sender.send);
    expect(mine()).toHaveLength(1);
    expect(mine()[0].payload.title).toBe("2 avisos de mantenimiento");
    expect(mine()[0].payload.body).toBe("Carro IT1 — SOAT: vence en 7 días\nCarro IT1 — Cambio de aceite: próximo");
    expect(mine()[0].payload.url).toBe(`/panel/vehiculos/${user.vehicleId}`);
    expect(logRows(user.userId).map((r) => [r.subject_id, r.stage, r.status])).toEqual(
      expect.arrayContaining([
        [user.oilRuleId, "soon", "sent"],
        [user.soatRuleId, "very_soon", "sent"],
      ]),
    );

    await run(sender.send);
    expect(mine()).toHaveLength(1);

    // SOAT renewed today, expiring in 20 days: new cycle (new service id) at stage `soon`.
    asUser(
      user.userId,
      `insert into public.service_records (account_id, vehicle_id, maintenance_type_id, service_date, expires_on)
       select '${user.accountId}', '${user.vehicleId}', id, private.today_bogota(), private.today_bogota() + 20
       from public.maintenance_types where code = 'soat';`,
    );
    await run(sender.send);
    expect(mine()).toHaveLength(2);
    expect(mine()[1].payload.title).toBe("1 aviso de mantenimiento");
    expect(mine()[1].payload.body).toBe("Carro IT1 — SOAT: vence en 20 días");
    expect(logRows(user.userId)).toHaveLength(3);
    expect(logRows(user.userId).every((r) => r.status === "sent")).toBe(true);
  });

  it("a stale reserved row is re-checked: obsolete after a new service, never sent", async () => {
    const user = seedUser("IT3", created);
    // A previous run reserved the oil notice and died before sending (lease already expired).
    psql(`insert into public.notification_log (user_id, subject_id, stage, cycle_key, channel, status, attempts, next_attempt_at)
      values ('${user.userId}', '${user.oilRuleId}', 'soon', 'old-cycle', 'push', 'pending', 1, now() - interval '1 minute');`);
    const sender = fakeSender();
    await run(sender.send);
    const rows = logRows(user.userId);
    expect(rows.find((r) => r.subject_id === user.oilRuleId && r.status === "obsolete")).toBeDefined();
    // The current cycle is still notified (once), together with the SOAT notice.
    expect(sender.pushes.filter((p) => p.endpoint === user.endpoint)).toHaveLength(1);
  });

  it("concurrent runs never send the same notice twice", async () => {
    const user = seedUser("IT2", created);
    const a = fakeSender();
    const b = fakeSender();
    await Promise.all([run(a.send), run(b.send)]);
    const pushes = [...a.pushes, ...b.pushes].filter((p) => p.endpoint === user.endpoint);
    // Each key is reserved by exactly one run: one push with both items, or one per run with one each.
    const lines = pushes.flatMap((p) => p.payload.body.split("\n"));
    expect(lines.sort()).toEqual(["Carro IT2 — Cambio de aceite: próximo", "Carro IT2 — SOAT: vence en 7 días"]);
    const rows = logRows(user.userId);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === "sent")).toBe(true);
  });

  it("a temporary failure (http_500) is retried by the next due run exactly once, then nothing (F5)", async () => {
    const user = seedUser("IT4", created);
    const failing = fakeSender({ [user.endpoint]: { status: "failed", code: "http_500" } });
    await run(failing.send);
    expect(logRows(user.userId).map((r) => r.status)).toEqual(["failed", "failed"]);

    // Not due yet (20 h backoff): an immediate run sends nothing.
    const early = fakeSender();
    await run(early.send);
    expect(early.pushes.filter((p) => p.endpoint === user.endpoint)).toHaveLength(0);

    // Local only: make the retry due now.
    psql(`update public.notification_log set next_attempt_at = now() - interval '1 minute'
      where user_id = '${user.userId}' and status = 'failed';`);
    const retry = fakeSender();
    const summary = await run(retry.send);
    const mine = retry.pushes.filter((p) => p.endpoint === user.endpoint);
    expect(mine).toHaveLength(1);
    expect(mine[0].payload.title).toBe("2 avisos de mantenimiento");
    expect(summary.retriesResent).toBeGreaterThanOrEqual(2);
    expect(logRows(user.userId).map((r) => r.status)).toEqual(["sent", "sent"]);

    const third = fakeSender();
    await run(third.send);
    expect(third.pushes.filter((p) => p.endpoint === user.endpoint)).toHaveLength(0);
  });

  it("one of two devices is gone: that subscription is deleted and the rows are sent (F5)", async () => {
    const user = seedUser("IT5", created);
    const second = `https://web.push.apple.com/job-it-second-${user.userId}`;
    asUser(
      user.userId,
      `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('${second}', '${P256DH}', '${AUTH}');`,
    );
    const sender = fakeSender({ [second]: { status: "gone" } });
    await run(sender.send);
    expect(sender.pushes.filter((p) => p.endpoint === user.endpoint || p.endpoint === second)).toHaveLength(2);
    const endpoints = psql(
      `select string_agg(endpoint, ',') from public.push_subscriptions where user_id = '${user.userId}';`,
    );
    expect(endpoints).toBe(user.endpoint);
    expect(logRows(user.userId).map((r) => r.status)).toEqual(["sent", "sent"]);
  });
});
