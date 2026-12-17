import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PUSH_AUTH_MAX,
  PUSH_AUTH_PATTERN,
  PUSH_ENDPOINT_MAX,
  PUSH_ENDPOINT_MIN,
  PUSH_ENDPOINT_PATH_PG,
  PUSH_HOST_PATTERNS,
  PUSH_P256DH_MAX,
  PUSH_P256DH_PATTERN,
  PUSH_SUBSCRIPTION_LIMIT,
} from "./constants/push";
import { pushEndpointSchema, pushSubscriptionSchema } from "./push";

// Synthetic keys and endpoints (shapes of real ones, no real device).
const P256DH = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";
const valid = (endpoint = "https://web.push.apple.com/fake-device") => ({
  endpoint,
  keys: { p256dh: P256DH, auth: AUTH },
});

const migration = readFileSync(
  join(import.meta.dir, "../../../supabase/migrations/20261216120000_notifications.sql"),
  "utf8",
);

const optinMigration = readFileSync(
  join(import.meta.dir, "../../../supabase/migrations/20261216130000_push_optin.sql"),
  "utf8",
);

/** The push_subscriptions endpoint CHECK, with the SQL string literals joined as PostgreSQL does. */
function endpointCheck(): { min: number; max: number; regex: string } {
  const block = migration.match(/endpoint text not null unique\s+check \(([\s\S]*?)\)\),\n/)?.[1];
  if (!block) throw new Error("endpoint CHECK not found in the migration");
  const length = block.match(/char_length\(endpoint\) between (\d+) and (\d+)/);
  const regexPart = block.slice(block.indexOf("endpoint ~"));
  const literals = [...regexPart.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replaceAll("''", "'"));
  return { min: Number(length?.[1]), max: Number(length?.[2]), regex: literals.join("") };
}

describe("push constants mirror the database CHECKs exactly", () => {
  it("endpoint length bounds", () => {
    const check = endpointCheck();
    expect(check.min).toBe(PUSH_ENDPOINT_MIN);
    expect(check.max).toBe(PUSH_ENDPOINT_MAX);
  });

  it("endpoint host allowlist (same fragments, same order)", () => {
    expect(endpointCheck().regex).toBe(`^https://(${PUSH_HOST_PATTERNS.join("|")})${PUSH_ENDPOINT_PATH_PG}`);
  });

  it("key patterns", () => {
    expect(migration).toContain(`p256dh text not null check (p256dh ~ '${PUSH_P256DH_PATTERN}')`);
    expect(migration).toContain(`auth text not null check (auth ~ '${PUSH_AUTH_PATTERN}')`);
  });

  it("per-user limit", () => {
    expect(migration).toContain(`if v_count >= ${PUSH_SUBSCRIPTION_LIMIT} then`);
    expect(migration).toContain(`detail = 'limit=${PUSH_SUBSCRIPTION_LIMIT}'`);
  });
});

describe("push constants mirror the register_push_subscription pre-checks (017c migration)", () => {
  it("oversized-input bounds", () => {
    expect(optinMigration).toContain(
      `or char_length(p_endpoint) > ${PUSH_ENDPOINT_MAX} or char_length(p_p256dh) > ${PUSH_P256DH_MAX} or char_length(p_auth) > ${PUSH_AUTH_MAX} then`,
    );
  });

  it("the bounds admit the longest valid keys (padded) and nothing longer is needed", () => {
    expect(PUSH_P256DH_MAX).toBe(87 + 1);
    expect(PUSH_AUTH_MAX).toBe(22 + 2);
  });

  it("the test-notification limit is one per minute", () => {
    expect(optinMigration).toContain("where t.last_sent_at <= now() - interval '1 minute'");
  });
});

describe("pushSubscriptionSchema", () => {
  it.each([
    "https://web.push.apple.com/QGuQyavXutnMH9UV8hAsEb3S6yTbFbbP8Ww6IAFT1Xh4",
    "https://fcm.googleapis.com/fcm/send/dXkFWcWxRP4:APA91bHr8V6Lmnkn3pQ2y0Ci3YbJXgJ3",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB7Xq2f",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk-fake-test-token",
  ])("accepts %s", (endpoint) => {
    expect(pushSubscriptionSchema.safeParse(valid(endpoint)).success).toBe(true);
  });

  it.each([
    "http://web.push.apple.com/x",
    "https://127.0.0.1/x",
    "https://localhost/x",
    "https://u:p@web.push.apple.com/x",
    "https://evil.example/x",
    "https://web.push.apple.com.evil.example/x",
    "https://web.push.apple.com:8443/x",
    "https://push.apple.com/x",
    "https://WEB.PUSH.APPLE.COM/x",
    "https://web.push.apple.com",
    "https://web.push.apple.com/with space",
    "https://web.push.apple.com/x\nhttps://evil.example/",
  ])("rejects endpoint %s", (endpoint) => {
    expect(pushEndpointSchema.safeParse(endpoint).success).toBe(false);
  });

  it("rejects an oversized endpoint", () => {
    expect(pushEndpointSchema.safeParse(`https://web.push.apple.com/${"a".repeat(PUSH_ENDPOINT_MAX)}`).success).toBe(
      false,
    );
    const atMax = `https://web.push.apple.com/${"a".repeat(PUSH_ENDPOINT_MAX - 27)}`;
    expect(atMax).toHaveLength(PUSH_ENDPOINT_MAX);
    expect(pushEndpointSchema.safeParse(atMax).success).toBe(true);
  });

  it("accepts padded keys", () => {
    expect(
      pushSubscriptionSchema.safeParse({ ...valid(), keys: { p256dh: `${P256DH}=`, auth: `${AUTH}==` } }).success,
    ).toBe(true);
  });

  it.each([
    ["short p256dh", { p256dh: P256DH.slice(0, 80), auth: AUTH }],
    ["long p256dh", { p256dh: `${P256DH}AA`, auth: AUTH }],
    ["non-base64url p256dh", { p256dh: `${P256DH.slice(0, 86)}+`, auth: AUTH }],
    ["short auth", { p256dh: P256DH, auth: AUTH.slice(0, 20) }],
    ["oversized auth", { p256dh: P256DH, auth: "a".repeat(60) }],
    ["missing auth", { p256dh: P256DH }],
  ])("rejects %s", (_label, keys) => {
    expect(pushSubscriptionSchema.safeParse({ endpoint: valid().endpoint, keys }).success).toBe(false);
  });

  it("rejects malformed input", () => {
    for (const input of [null, undefined, "x", 1, [], { endpoint: valid().endpoint }]) {
      expect(pushSubscriptionSchema.safeParse(input).success).toBe(false);
    }
  });

  it("drops fields the server does not store", () => {
    const parsed = pushSubscriptionSchema.parse({ ...valid(), expirationTime: null, extra: "x" });
    expect(parsed).toEqual(valid());
  });
});
