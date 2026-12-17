import { afterEach, describe, expect, it, mock } from "bun:test";
import type { PushActionResult } from "@/server/push/types";
import {
  browserSubscription,
  cleanUpDeviceForSignOut,
  type DeviceSubscription,
  registerServiceWorker,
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
