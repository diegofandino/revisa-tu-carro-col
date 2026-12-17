import type { BrowserContext, Page } from "@playwright/test";
import { PASSWORD } from "./auth";
import { localSupabase } from "./supabase";

// Browser push APIs stubbed in the page (tasks 017c, 017f): real push delivery cannot be automated.
// Service worker registration, PushManager and Notification are replaced with a synthetic endpoint
// and keys; the Server Actions, the definer function and RLS run for real against the local stack.

/**
 * supported: permission "default" until subscribe (then granted) · denied: already blocked ·
 * deny-on-prompt: never asked, and the user answers "No permitir" in the iOS dialog · unsupported.
 */
export type StubMode = "supported" | "denied" | "deny-on-prompt" | "unsupported";

export const FAKE_ENDPOINT_KEY = "e2e-fake-push-endpoint";
const P256DH = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";

export interface StubOptions {
  /** Pretend to run as the installed home-screen app (display-mode standalone). */
  standalone?: boolean;
  /** The service worker becomes active this long after register() (default: at once). */
  activateAfterMs?: number;
  /** subscribe() (the iOS permission dialog) takes this long to answer (default: at once). */
  subscribeDelayMs?: number;
}

/**
 * Runs before any page script, on one page or on every page of a context. The fake subscription
 * survives reloads (localStorage). `window.__e2eStandaloneChecked` turns true once the app asked
 * whether it runs standalone (so a test can wait for that before asserting nothing appeared);
 * `__e2eSwRegistered` / `__e2eSwActive` follow the fake worker's lifecycle. As in browsers,
 * subscribe() throws InvalidStateError until the worker is active.
 */
export async function stubPush(target: Page | BrowserContext, mode: StubMode, options: StubOptions = {}) {
  await target.addInitScript(
    ({ mode, standalone, activateAfterMs, subscribeDelayMs, key, p256dh, auth }) => {
      const w = window as unknown as {
        __e2eStandaloneChecked: boolean;
        __e2eSwRegistered: boolean;
        __e2eSwActive: boolean;
      };
      w.__e2eStandaloneChecked = false;
      w.__e2eSwRegistered = false;
      w.__e2eSwActive = false;
      const realMatchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query: string) => {
        if (query !== "(display-mode: standalone)") return realMatchMedia(query);
        w.__e2eStandaloneChecked = true;
        // A plain object: MediaQueryList's `matches` is a getter and cannot be overridden by assignment.
        const noop = () => undefined;
        return {
          matches: standalone,
          media: query,
          onchange: null,
          addListener: noop,
          removeListener: noop,
          addEventListener: noop,
          removeEventListener: noop,
          dispatchEvent: () => false,
        } as MediaQueryList;
      };
      if (mode === "unsupported") {
        // iPhone Safari outside the home-screen app: no PushManager.
        Object.defineProperty(window, "PushManager", { value: undefined, configurable: true });
        return;
      }
      // A "No permitir" answer persists on the device, like the real permission.
      const deniedKey = `${key}-denied`;
      let permission: NotificationPermission =
        mode === "denied" || localStorage.getItem(deniedKey)
          ? "denied"
          : localStorage.getItem(key)
            ? "granted"
            : "default";
      const makeSub = (endpoint: string) => ({
        endpoint,
        toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh, auth } }),
        unsubscribe: async () => {
          localStorage.removeItem(key);
          return true;
        },
      });
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const pushManager = {
        getSubscription: async () => {
          const endpoint = localStorage.getItem(key);
          return endpoint ? makeSub(endpoint) : null;
        },
        subscribe: async () => {
          if (!w.__e2eSwActive) throw new DOMException("no active service worker", "InvalidStateError");
          if (permission === "denied") throw new DOMException("denied", "NotAllowedError");
          if (subscribeDelayMs > 0) await wait(subscribeDelayMs);
          if (mode === "deny-on-prompt") {
            permission = "denied";
            localStorage.setItem(deniedKey, "1");
            throw new DOMException("denied", "NotAllowedError");
          }
          permission = "granted";
          const endpoint = `https://web.push.apple.com/e2e-fake-${crypto.randomUUID()}`;
          localStorage.setItem(key, endpoint);
          return makeSub(endpoint);
        },
      };
      const registration = { scope: `${location.origin}/`, pushManager };
      let activate: () => void = () => undefined;
      const ready = new Promise<typeof registration>((resolve) => {
        activate = () => {
          w.__e2eSwActive = true;
          resolve(registration);
        };
      });
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: {
          register: async () => {
            if (!w.__e2eSwRegistered) {
              w.__e2eSwRegistered = true;
              if (activateAfterMs > 0) setTimeout(activate, activateAfterMs);
              else activate();
            }
            return registration;
          },
          getRegistration: async () => registration,
          ready,
        },
      });
      Object.defineProperty(window, "PushManager", { configurable: true, value: class PushManager {} });
      const fakeNotification = function Notification() {};
      Object.defineProperty(fakeNotification, "permission", { get: () => permission });
      Object.defineProperty(window, "Notification", { configurable: true, value: fakeNotification });
    },
    {
      mode,
      standalone: options.standalone === true,
      activateAfterMs: options.activateAfterMs ?? 0,
      subscribeDelayMs: options.subscribeDelayMs ?? 0,
      key: FAKE_ENDPOINT_KEY,
      p256dh: P256DH,
      auth: AUTH,
    },
  );
}

/** This browser's fake endpoint, or null. */
export const fakeEndpoint = (page: Page) => page.evaluate((key) => localStorage.getItem(key), FAKE_ENDPOINT_KEY);

/** Registers an endpoint for a user through the real definer function, with their own session. */
export async function registerAs(email: string, endpoint: string) {
  const supabase = localSupabase();
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (signInError) throw new Error("could not sign in the e2e user");
  const { error } = await supabase.rpc("register_push_subscription", {
    p_endpoint: endpoint,
    p_p256dh: P256DH,
    p_auth: AUTH,
  });
  await supabase.auth.signOut({ scope: "local" });
  if (error) throw new Error("could not register the endpoint");
}

/** The user's rows, read through RLS with their own session on a separate client (not the browser's). */
export async function ownEndpoints(email: string): Promise<string[]> {
  const supabase = localSupabase();
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (signInError) throw new Error("could not sign in the e2e user");
  const { data, error } = await supabase.from("push_subscriptions").select("endpoint");
  await supabase.auth.signOut({ scope: "local" });
  if (error) throw new Error("could not read push_subscriptions");
  return (data ?? []).map((r) => r.endpoint as string);
}
