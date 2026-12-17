import type { PushActionResult } from "@/server/push/types";
import { SERVICE_WORKER_URL } from "./constants/service-worker";

/**
 * Browser-side helpers for this device's push subscription (client components only).
 * The service worker is static (public/sw.js), same origin, scope "/", never served from HTTP cache.
 */

/** Sign-out must never hang on a slow network: give up on the device cleanup after this. */
const CLEANUP_TIMEOUT_MS = 3000;

/** The parts of a browser PushSubscription the sign-out cleanup uses. */
export interface DeviceSubscription {
  endpoint: string;
  unsubscribe(): Promise<boolean>;
}

export function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: "/", updateViaCache: "none" });
}

/** This browser's push subscription, or null (no service worker, no push, not subscribed). */
export async function browserSubscription(): Promise<DeviceSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager?.getSubscription()) ?? null;
}

export interface SignOutCleanupDeps {
  getSubscription: () => Promise<DeviceSubscription | null>;
  /** The unsubscribe Server Action: deletes the caller's own row, tells whether there was one. */
  removeOnServer: (endpoint: string) => Promise<PushActionResult>;
  timeoutMs?: number;
}

/**
 * "Salir" (Q14, review F3): the server deletes the caller's row first; the browser is unsubscribed
 * only when that row was the caller's. If the device now belongs to another user of the phone, their
 * subscription keeps working. Returns this device's endpoint (signOut deletes the caller's row again
 * as a fallback) or null. Never throws and never takes longer than the timeout.
 */
export async function cleanUpDeviceForSignOut({
  getSubscription,
  removeOnServer,
  timeoutMs = CLEANUP_TIMEOUT_MS,
}: SignOutCleanupDeps): Promise<string | null> {
  let endpoint: string | null = null;
  const work = (async () => {
    const subscription = await getSubscription();
    if (!subscription) return;
    endpoint = subscription.endpoint;
    const result = await removeOnServer(subscription.endpoint);
    if (result.ok && result.removed === true) await subscription.unsubscribe().catch(() => false);
  })().catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([work, timeout]);
  clearTimeout(timer);
  return endpoint;
}
