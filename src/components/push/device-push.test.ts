import { afterEach, describe, expect, it, mock } from "bun:test";
import type { PushActionResult } from "@/server/push/types";
import {
  activateDevicePush,
  browserSubscription,
  cleanUpDeviceForSignOut,
  type DeviceSubscription,
  registerServiceWorker,
  safely,
} from "./device-push";

const ENDPOINT = "https://web.push.apple.com/fake-device";

function device() {
  const unsubscribe = mock(async () => true);
  const subscription: DeviceSubscription = { endpoint: ENDPOINT, unsubscribe };
  return { subscription, unsubscribe };
}
const server = (result: PushActionResult | Error) =>
  mock(async (_endpoint: string) => {
    if (result instanceof Error) throw result;
    return result;
  });

describe("cleanUpDeviceForSignOut (Salir, review F3)", () => {
  it("no subscription on this browser: no server call, null", async () => {
    const removeOnServer = server({ ok: true, removed: false });
    expect(await cleanUpDeviceForSignOut({ getSubscription: async () => null, removeOnServer })).toBeNull();
    expect(removeOnServer).not.toHaveBeenCalled();
  });

  it("the caller's own device: the server deletes first, then the browser unsubscribes", async () => {
    const { subscription, unsubscribe } = device();
    const order: string[] = [];
    const removeOnServer = mock(async () => {
      order.push("server");
      return { ok: true, removed: true } as PushActionResult;
    });
    unsubscribe.mockImplementation(async () => {
      order.push("browser");
      return true;
    });
    expect(await cleanUpDeviceForSignOut({ getSubscription: async () => subscription, removeOnServer })).toBe(ENDPOINT);
    expect(removeOnServer).toHaveBeenCalledWith(ENDPOINT);
    expect(order).toEqual(["server", "browser"]);
  });

  it("the device now belongs to another user (no row of the caller): the browser stays subscribed", async () => {
    const { subscription, unsubscribe } = device();
    await cleanUpDeviceForSignOut({
      getSubscription: async () => subscription,
      removeOnServer: server({ ok: true, removed: false }),
    });
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it("a failing unsubscribePushAction (error result or network error) never unsubscribes the browser", async () => {
    for (const failure of [{ ok: false, message: "x" } as PushActionResult, new Error("offline")]) {
      const { subscription, unsubscribe } = device();
      expect(
        await cleanUpDeviceForSignOut({ getSubscription: async () => subscription, removeOnServer: server(failure) }),
      ).toBe(ENDPOINT);
      expect(unsubscribe).not.toHaveBeenCalled();
    }
  });

  it("never throws: a broken browser API or a failing unsubscribe still lets sign-out go on", async () => {
    expect(
      await cleanUpDeviceForSignOut({
        getSubscription: async () => Promise.reject(new Error("no service worker")),
        removeOnServer: server({ ok: true, removed: true }),
      }),
    ).toBeNull();
    const { subscription, unsubscribe } = device();
    unsubscribe.mockImplementation(async () => Promise.reject(new Error("push service down")));
    expect(
      await cleanUpDeviceForSignOut({
        getSubscription: async () => subscription,
        removeOnServer: server({ ok: true, removed: true }),
      }),
    ).toBe(ENDPOINT);
  });

  it("is capped: a hanging server call does not block sign-out (endpoint kept for the server fallback)", async () => {
    const { subscription, unsubscribe } = device();
    const started = performance.now();
    const endpoint = await cleanUpDeviceForSignOut({
      getSubscription: async () => subscription,
      removeOnServer: () => new Promise<PushActionResult>(() => {}),
      timeoutMs: 30,
    });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(endpoint).toBe(ENDPOINT);
    expect(unsubscribe).not.toHaveBeenCalled();
  });
});

describe("browser wrappers (fake navigator)", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const setNavigator = (value: object) =>
    Object.defineProperty(globalThis, "navigator", { value, configurable: true, writable: true });
  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
  });

  it("registers /sw.js with scope / and no HTTP cache for updates", async () => {
    const register = mock(async () => ({}));
    setNavigator({ serviceWorker: { register } });
    await registerServiceWorker();
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/", updateViaCache: "none" });
  });

  it("browserSubscription: null without service worker, registration or push; the subscription otherwise", async () => {
    setNavigator({});
    expect(await browserSubscription()).toBeNull();
    setNavigator({ serviceWorker: { getRegistration: async () => undefined } });
    expect(await browserSubscription()).toBeNull();
    setNavigator({ serviceWorker: { getRegistration: async () => ({}) } }); // iPhone Safari: no pushManager
    expect(await browserSubscription()).toBeNull();
    const { subscription } = device();
    const getRegistration = mock(async () => ({ pushManager: { getSubscription: async () => subscription } }));
    setNavigator({ serviceWorker: { getRegistration } });
    expect(await browserSubscription()).toBe(subscription);
    expect(getRegistration).toHaveBeenCalledWith("/");
  });
});

describe("activateDevicePush (shared by the Ajustes card and the first-run sheet)", () => {
  const VAPID = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
  const KEYS = { p256dh: "p", auth: "a" };

  function browserSub(endpoint = ENDPOINT) {
    const unsubscribe = mock(async () => true);
    return { endpoint, unsubscribe, toJSON: () => ({ endpoint, expirationTime: null, keys: KEYS }) };
  }
  type Sub = ReturnType<typeof browserSub>;

  function registrationWith(result: Sub | Error) {
    const subscribe = mock(async (_options: PushSubscriptionOptionsInit) => {
      if (result instanceof Error) throw result;
      return result;
    });
    return { registration: { pushManager: { subscribe } }, subscribe };
  }

  it("subscribes with the VAPID key, registers on the server, reports on", async () => {
    const sub = browserSub();
    const { registration, subscribe } = registrationWith(sub);
    const register = mock(async () => ({ ok: true, message: "Avisos activados." }) as PushActionResult);
    const outcome = await activateDevicePush<Sub>({
      registration,
      existing: null,
      vapidPublicKey: VAPID,
      register,
      permission: () => "granted",
    });
    expect(outcome).toEqual({ kind: "on", subscription: sub, message: "Avisos activados." });
    const options = subscribe.mock.calls[0]?.[0];
    if (!options) throw new Error("subscribe was not called");
    expect(options.userVisibleOnly).toBe(true);
    expect((options.applicationServerKey as Uint8Array).length).toBe(65);
    expect(register).toHaveBeenCalledWith({ endpoint: ENDPOINT, keys: KEYS });
  });

  it("an existing browser subscription is only registered (no second subscribe)", async () => {
    const sub = browserSub();
    const { registration, subscribe } = registrationWith(new Error("must not be called"));
    const outcome = await activateDevicePush<Sub>({
      registration,
      existing: sub,
      vapidPublicKey: VAPID,
      register: async () => ({ ok: true }),
      permission: () => "granted",
    });
    expect(outcome).toEqual({ kind: "on", subscription: sub, message: "" });
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("a lazy registration getter is awaited", async () => {
    const sub = browserSub();
    const { registration } = registrationWith(sub);
    const outcome = await activateDevicePush<Sub>({
      registration: async () => registration,
      existing: null,
      vapidPublicKey: VAPID,
      register: async () => ({ ok: true }),
      permission: () => "granted",
    });
    expect(outcome.kind).toBe("on");
  });

  it("the user denies the iOS dialog: denied, no server call", async () => {
    const { registration } = registrationWith(new DOMException("denied", "NotAllowedError"));
    const register = mock(async () => ({ ok: true }) as PushActionResult);
    const outcome = await activateDevicePush<Sub>({
      registration,
      existing: null,
      vapidPublicKey: VAPID,
      register,
      permission: () => "denied",
    });
    expect(outcome).toEqual({ kind: "denied" });
    expect(register).not.toHaveBeenCalled();
  });

  it("subscribe fails for another reason: generic error", async () => {
    const { registration } = registrationWith(new Error("push service down"));
    const outcome = await activateDevicePush<Sub>({
      registration,
      existing: null,
      vapidPublicKey: VAPID,
      register: async () => ({ ok: true }),
      permission: () => "default",
    });
    expect(outcome).toEqual({
      kind: "error",
      subscription: null,
      message: "No pudimos activar los avisos. Inténtalo de nuevo.",
    });
  });

  it("server refuses a new subscription: the browser one is undone (no orphan)", async () => {
    const sub = browserSub();
    const { registration } = registrationWith(sub);
    const outcome = await activateDevicePush<Sub>({
      registration,
      existing: null,
      vapidPublicKey: VAPID,
      register: async () => ({ ok: false, message: "No pudimos guardar los avisos." }),
      permission: () => "granted",
    });
    expect(outcome).toEqual({ kind: "error", subscription: null, message: "No pudimos guardar los avisos." });
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("server refuses an existing subscription: it is kept", async () => {
    const sub = browserSub();
    const { registration } = registrationWith(sub);
    const outcome = await activateDevicePush<Sub>({
      registration,
      existing: sub,
      vapidPublicKey: VAPID,
      register: async () => ({ ok: false, message: "x" }),
      permission: () => "granted",
    });
    expect(outcome).toEqual({ kind: "error", subscription: sub, message: "x" });
    expect(sub.unsubscribe).not.toHaveBeenCalled();
  });

  it("network failure of the Server Action becomes an error result", async () => {
    const sub = browserSub();
    sub.unsubscribe.mockImplementation(async () => {
      throw new Error("also offline");
    });
    const { registration } = registrationWith(sub);
    const outcome = await activateDevicePush<Sub>({
      registration,
      existing: null,
      vapidPublicKey: VAPID,
      register: async () => {
        throw new TypeError("Load failed");
      },
      permission: () => "granted",
    });
    expect(outcome).toEqual({
      kind: "error",
      subscription: null,
      message: "No pudimos activar los avisos. Inténtalo de nuevo.",
    });
  });
});

describe("safely", () => {
  it("passes results through and turns a throw into the given message", async () => {
    expect(await safely(async () => ({ ok: true }))).toEqual({ ok: true });
    expect(
      await safely(async () => {
        throw new Error("offline");
      }),
    ).toEqual({ ok: false, message: "No pudimos conectarnos. Revisa tu conexión e inténtalo de nuevo." });
    expect(
      await safely(async () => {
        throw new Error("offline");
      }, "otro"),
    ).toEqual({ ok: false, message: "otro" });
  });
});
