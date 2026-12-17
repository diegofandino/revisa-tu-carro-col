import { afterEach, describe, expect, it, mock } from "bun:test";

mock.module("server-only", () => ({}));
const { parseVapidConfig, pushPublicKey, vapidConfig } = await import("./vapid");

// Obviously fake, well-formed values (right lengths, not a real key pair).
const FAKE = {
  VAPID_SUBJECT: "mailto:no-reply@example.test",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: `B${"A".repeat(86)}`,
  VAPID_PRIVATE_KEY: "F".repeat(43),
};
const NAMES = Object.keys(FAKE) as (keyof typeof FAKE)[];
const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));

describe("parseVapidConfig", () => {
  it("accepts a complete, well-formed config", () => {
    expect(parseVapidConfig(FAKE)).toEqual({
      subject: FAKE.VAPID_SUBJECT,
      publicKey: FAKE.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
      privateKey: FAKE.VAPID_PRIVATE_KEY,
    });
    expect(parseVapidConfig({ ...FAKE, VAPID_SUBJECT: "https://example.test/contacto" })?.subject).toBe(
      "https://example.test/contacto",
    );
  });

  it.each(NAMES)("is null (push off, fail safe) when %s is missing", (name) => {
    expect(parseVapidConfig({ ...FAKE, [name]: undefined })).toBeNull();
    expect(parseVapidConfig({ ...FAKE, [name]: "" })).toBeNull();
  });

  it.each([
    ["subject without mailto/https", { VAPID_SUBJECT: "no-reply@example.test" }],
    ["http subject", { VAPID_SUBJECT: "http://example.test" }],
    ["short public key", { NEXT_PUBLIC_VAPID_PUBLIC_KEY: "B".repeat(60) }],
    ["padded public key", { NEXT_PUBLIC_VAPID_PUBLIC_KEY: `${"B".repeat(86)}=` }],
    ["long private key", { VAPID_PRIVATE_KEY: "F".repeat(44) }],
    ["non-base64url private key", { VAPID_PRIVATE_KEY: `${"F".repeat(42)}+` }],
  ])("is null for a %s", (_label, override) => {
    expect(parseVapidConfig({ ...FAKE, ...override })).toBeNull();
  });
});

describe("vapidConfig / pushPublicKey read process.env per call", () => {
  afterEach(() => {
    for (const n of NAMES) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
    }
  });

  it("returns the public key only with the full config", () => {
    Object.assign(process.env, FAKE);
    expect(vapidConfig()?.privateKey).toBe(FAKE.VAPID_PRIVATE_KEY);
    expect(pushPublicKey()).toBe(FAKE.NEXT_PUBLIC_VAPID_PUBLIC_KEY);
    delete process.env.VAPID_PRIVATE_KEY;
    expect(vapidConfig()).toBeNull();
    expect(pushPublicKey()).toBeNull();
  });
});
