/**
 * Pure logic of the "Avisos" card (task 017c): which state to show and how to serialize a browser
 * subscription. No DOM access here, so it is unit-tested without a browser.
 */

export type PushCardState =
  | "checking"
  /** Browser without Web Push (iPhone outside the home-screen app, Brave on iOS, old browsers). */
  | "unsupported"
  /** Installed app, but the OS has no Web Push (iOS before 16.4). */
  | "update-os"
  | "off"
  | "denied"
  | "on"
  /** The service worker could not be registered. */
  | "unavailable";

export interface PushEnvironment {
  supported: boolean;
  standalone: boolean;
}

/** The parts of `window` the detection reads (a structural type, so tests pass a plain object). */
export interface PushWindow {
  navigator: { serviceWorker?: unknown; standalone?: boolean };
  PushManager?: unknown;
  Notification?: unknown;
  matchMedia?: (query: string) => { matches: boolean };
}

export function detectPushEnvironment(win: PushWindow): PushEnvironment {
  const supported =
    win.navigator.serviceWorker != null &&
    typeof win.PushManager === "function" &&
    typeof win.Notification === "function";
  const standalone =
    win.matchMedia?.("(display-mode: standalone)").matches === true || win.navigator.standalone === true;
  return { supported, standalone };
}

export function cardState(input: {
  supported: boolean;
  standalone: boolean;
  permission: NotificationPermission | null;
  subscribed: boolean;
}): PushCardState {
  if (!input.supported) return input.standalone ? "update-os" : "unsupported";
  if (input.permission === "denied") return "denied";
  if (input.permission === "granted" && input.subscribed) return "on";
  return "off";
}

/** VAPID public key (base64url) to the bytes `pushManager.subscribe` expects. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const binary = atob((base64Url + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export interface SubscriptionPayload {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Only what the server stores (the server validates it again). */
export function subscriptionPayload(json: PushSubscriptionJSON): SubscriptionPayload {
  return {
    endpoint: json.endpoint ?? "",
    keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
  };
}
