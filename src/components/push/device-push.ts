import type { PushActionResult } from "@/server/push/types";
import { DEVICE_PUSH_MESSAGES } from "./constants/messages";
import { SERVICE_WORKER_URL } from "./constants/service-worker";
import { type SubscriptionPayload, subscriptionPayload, urlBase64ToUint8Array } from "./push-state";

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

/** A Server Action call that never throws: a network failure becomes an error result. */
export async function safely(
  call: () => Promise<PushActionResult>,
  message: string = DEVICE_PUSH_MESSAGES.networkFailed,
): Promise<PushActionResult> {
  try {
    return await call();
  } catch {
    return { ok: false, message };
  }
}

/** The parts of a browser PushSubscription the activation uses. */
export interface ActivatableSubscription extends DeviceSubscription {
  toJSON(): PushSubscriptionJSON;
}

/** The parts of a ServiceWorkerRegistration the activation uses. */
export interface ActivatableRegistration {
  pushManager: {
    subscribe(options: PushSubscriptionOptionsInit): Promise<ActivatableSubscription>;
  };
}

export interface ActivateDeps<S extends ActivatableSubscription> {
  /** Resolved BEFORE the tap (iOS: the subscribe call must be the first await after the gesture). */
  registration: ActivatableRegistration | (() => Promise<ActivatableRegistration>);
  /** This browser's current subscription, if any (it is then only registered on the server). */
  existing: S | null;
  vapidPublicKey: string;
  /** The subscribe Server Action. */
  register: (payload: SubscriptionPayload) => Promise<PushActionResult>;
  /** Current notification permission (read after a failed subscribe). */
  permission: () => NotificationPermission;
}

export type ActivateOutcome<S extends ActivatableSubscription> =
  | { kind: "on"; subscription: S; message: string }
  | { kind: "denied" }
  | { kind: "error"; subscription: S | null; message: string };

/**
 * "Activar avisos" (task 017c, shared by the Ajustes card and the first-run sheet in 017f): subscribe
 * this browser (opens the iOS permission dialog), then register it for the signed-in user. A browser
 * subscription created here is undone when the server refuses it, so no orphan is left behind.
 */
export async function activateDevicePush<S extends ActivatableSubscription>({
  registration,
  existing,
  vapidPublicKey,
  register,
  permission,
}: ActivateDeps<S>): Promise<ActivateOutcome<S>> {
  let subscription = existing;
  let created = false;
  try {
    if (!subscription) {
      const reg = typeof registration === "function" ? await registration() : registration;
      // First await after the tap when the registration is already resolved, so Safari still sees
      // the user gesture.
      subscription = (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      })) as S;
      created = true;
    }
  } catch {
    if (permission() === "denied") return { kind: "denied" };
    return { kind: "error", subscription: existing, message: DEVICE_PUSH_MESSAGES.activateFailed };
  }
  const payload = subscriptionPayload(subscription.toJSON());
  const result = await safely(() => register(payload), DEVICE_PUSH_MESSAGES.activateFailed);
  if (!result.ok) {
    if (created) {
      await subscription.unsubscribe().catch(() => false);
      return { kind: "error", subscription: null, message: result.message };
    }
    return { kind: "error", subscription, message: result.message };
  }
  return { kind: "on", subscription, message: result.message ?? "" };
}
