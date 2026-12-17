import { describe, expect, it } from "bun:test";
import { cardState, detectPushEnvironment, subscriptionPayload, urlBase64ToUint8Array } from "./push-state";

class FakePushManager {}
class FakeNotification {}
const media = (standalone: boolean) => (query: string) => ({
  matches: standalone && query === "(display-mode: standalone)",
});

describe("detectPushEnvironment", () => {
  it("supported when service worker, PushManager and Notification exist", () => {
    expect(
      detectPushEnvironment({
        navigator: { serviceWorker: {} },
        PushManager: FakePushManager,
        Notification: FakeNotification,
        matchMedia: media(false),
      }),
    ).toEqual({ supported: true, standalone: false });
  });

  it("iPhone Safari outside the home-screen app: service worker but no PushManager", () => {
    expect(detectPushEnvironment({ navigator: { serviceWorker: {} }, matchMedia: media(false) })).toEqual({
      supported: false,
      standalone: false,
    });
  });

  it("missing Notification or service worker is unsupported", () => {
    expect(detectPushEnvironment({ navigator: { serviceWorker: {} }, PushManager: FakePushManager }).supported).toBe(
      false,
    );
    expect(
      detectPushEnvironment({ navigator: {}, PushManager: FakePushManager, Notification: FakeNotification }).supported,
    ).toBe(false);
  });

  it("standalone from display-mode or the legacy navigator.standalone", () => {
    expect(detectPushEnvironment({ navigator: {}, matchMedia: media(true) }).standalone).toBe(true);
    expect(detectPushEnvironment({ navigator: { standalone: true } }).standalone).toBe(true);
    expect(detectPushEnvironment({ navigator: { standalone: false } }).standalone).toBe(false);
  });
});

describe("cardState", () => {
  const base = {
    supported: true,
    standalone: true,
    permission: "default" as NotificationPermission,
    subscribed: false,
  };

  it.each([
    ["not supported in the browser", { ...base, supported: false, standalone: false }, "unsupported"],
    ["installed but the OS has no push", { ...base, supported: false, standalone: true }, "update-os"],
    ["permission not asked yet", base, "off"],
    ["denied", { ...base, permission: "denied" as const }, "denied"],
    ["denied wins over a stale subscription", { ...base, permission: "denied" as const, subscribed: true }, "denied"],
    ["granted and registered for this user", { ...base, permission: "granted" as const, subscribed: true }, "on"],
    ["granted but registered for nobody / another user", { ...base, permission: "granted" as const }, "off"],
    ["subscribed flag without permission", { ...base, subscribed: true }, "off"],
    ["no permission info", { ...base, permission: null }, "off"],
  ])("%s", (_label, input, expected) => {
    expect(cardState(input)).toBe(expected as ReturnType<typeof cardState>);
  });
});

describe("urlBase64ToUint8Array", () => {
  it("decodes base64url without padding", () => {
    expect([...urlBase64ToUint8Array("AQID")]).toEqual([1, 2, 3]);
    expect([...urlBase64ToUint8Array("-_8")]).toEqual([251, 255]);
  });

  it("a VAPID public key decodes to an uncompressed P-256 point (65 bytes, 0x04 prefix)", () => {
    const key = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
    const bytes = urlBase64ToUint8Array(key);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4);
  });
});

describe("subscriptionPayload", () => {
  it("keeps only endpoint and keys", () => {
    expect(
      subscriptionPayload({
        endpoint: "https://web.push.apple.com/fake",
        expirationTime: null,
        keys: { p256dh: "p", auth: "a" },
      }),
    ).toEqual({ endpoint: "https://web.push.apple.com/fake", keys: { p256dh: "p", auth: "a" } });
  });

  it("missing fields become empty strings (the server rejects them)", () => {
    expect(subscriptionPayload({})).toEqual({ endpoint: "", keys: { p256dh: "", auth: "" } });
  });
});
