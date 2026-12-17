/**
 * Minimal types for web-push 4.0.0 (ESM, ships no types). Only what src/server/push/web-push.ts uses,
 * checked against node_modules/web-push/src/index.js and web-push-lib.js. @types/web-push describes
 * the 3.x CommonJS package, so it is not added.
 */
declare module "web-push" {
  export interface PushSubscription {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }

  export interface VapidDetails {
    subject: string;
    publicKey: string;
    privateKey: string;
  }

  export interface RequestOptions {
    vapidDetails?: VapidDetails;
    TTL?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
    /** Base64url, at most 32 characters: a newer message with the same topic replaces an undelivered one. */
    topic?: string;
    /** Socket timeout in milliseconds. */
    timeout?: number;
  }

  export interface SendResult {
    statusCode: number;
    body: string;
    headers: Record<string, string | string[] | undefined>;
  }

  /** Non-2xx answer from the push service. `endpoint` and `body` must never be logged. */
  export class WebPushError extends Error {
    statusCode: number;
    headers: Record<string, string | string[] | undefined>;
    body: string;
    endpoint: string;
  }

  export function sendNotification(
    subscription: PushSubscription,
    payload?: string | Buffer | null,
    options?: RequestOptions,
  ): Promise<SendResult>;

  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
}
