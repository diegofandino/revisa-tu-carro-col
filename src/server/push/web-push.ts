import "server-only";
import { sendNotification, WebPushError } from "web-push";
import type { VapidConfig } from "./vapid";

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** What the service worker (public/sw.js) reads; it re-validates every field. */
export interface PushPayload {
  title: string;
  body: string;
  /** Same-origin path opened on tap. */
  url: string;
  /** Replaces an earlier notification with the same tag on the device. */
  tag: string;
}

export type PushSendOutcome = { status: "sent" } | { status: "gone" } | { status: "failed"; code: string };

/** Push service timeout; a server action must not hang on a slow push service. */
const SEND_TIMEOUT_MS = 10_000;
/** A test notification is pointless after an hour. */
const TTL_SECONDS = 60 * 60;

/**
 * Maps a send error to a short code (never the message, body, headers or endpoint, which can carry
 * the capability URL). 404/410 = the subscription no longer exists.
 */
export function classifyPushError(error: unknown): PushSendOutcome {
  if (error instanceof WebPushError) {
    if (error.statusCode === 404 || error.statusCode === 410) return { status: "gone" };
    return { status: "failed", code: `http_${Number.isInteger(error.statusCode) ? error.statusCode : "unknown"}` };
  }
  if (error instanceof Error && /timeout/i.test(error.message)) return { status: "failed", code: "timeout" };
  return { status: "failed", code: "send_error" };
}

export interface PushSendOptions {
  /** How long the push service keeps an undelivered message (default: 1 hour, the test notification). */
  ttlSeconds?: number;
  /** Web Push `Topic` (base64url, ≤ 32 chars): an undelivered message with the same topic is replaced. */
  topic?: string;
}

/** Sends one encrypted, VAPID-signed push (web-push does the crypto; we never implement it). */
export async function sendPush(
  target: PushTarget,
  payload: PushPayload,
  vapid: VapidConfig,
  { ttlSeconds = TTL_SECONDS, topic }: PushSendOptions = {},
): Promise<PushSendOutcome> {
  try {
    await sendNotification({ endpoint: target.endpoint, keys: target.keys }, JSON.stringify(payload), {
      vapidDetails: vapid,
      TTL: ttlSeconds,
      urgency: "normal",
      timeout: SEND_TIMEOUT_MS,
      ...(topic === undefined ? {} : { topic }),
    });
    return { status: "sent" };
  } catch (error) {
    return classifyPushError(error);
  }
}
