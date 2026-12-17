"use server";

import { createClient } from "@/lib/supabase/server";
import { pushEndpointSchema, pushSubscriptionSchema } from "@/lib/validation/push";
import { getCurrentUser } from "@/server/auth/session";
import { dbErrorMessage } from "@/server/db-errors";
import {
  deleteOwnPushSubscription,
  hasOwnPushSubscription,
  registerPushSubscription,
} from "@/server/repositories/push-subscriptions";
import { PUSH_MESSAGES } from "./constants/messages";
import { sendTestPush } from "./send-test";
import type { PushActionResult } from "./types";
import { vapidConfig } from "./vapid";
import { sendPush } from "./web-push";

/**
 * Push Server Actions (task 017c). Each one re-checks the session (getClaims) and validates its
 * input as untrusted; data access goes through the user's session, so RLS applies. No job secret
 * and no Supabase secret key is involved.
 */

/** Registers this device for the signed-in user; an endpoint of another user moves to this one (Q14). */
export async function subscribePushAction(input: unknown): Promise<PushActionResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: PUSH_MESSAGES.sessionEnded };
  // Fail safe: never store a subscription the server could not send to.
  if (!vapidConfig()) return { ok: false, message: PUSH_MESSAGES.notConfigured };

  const parsed = pushSubscriptionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: PUSH_MESSAGES.invalidSubscription };

  const supabase = await createClient();
  const result = await registerPushSubscription(supabase, parsed.data);
  if (!result.ok) {
    const known = result.error.code === "P0001" || result.error.code === "42501";
    return { ok: false, message: known ? dbErrorMessage(result.error) : PUSH_MESSAGES.saveFailed };
  }
  return { ok: true, message: PUSH_MESSAGES.subscribed, subscribed: true };
}

/**
 * Removes the caller's own row for this device (another user's row with the endpoint is untouched).
 * `removed` tells the browser whether the device was the caller's, so on sign-out it unsubscribes
 * the browser only then (review F3: a shared phone keeps the other user's subscription).
 */
export async function unsubscribePushAction(endpoint: unknown): Promise<PushActionResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: PUSH_MESSAGES.sessionEnded };

  const parsed = pushEndpointSchema.safeParse(endpoint);
  if (!parsed.success) return { ok: false, message: PUSH_MESSAGES.invalidSubscription };

  const supabase = await createClient();
  const result = await deleteOwnPushSubscription(supabase, user.id, parsed.data);
  if (!result.ok) return { ok: false, message: PUSH_MESSAGES.saveFailed };
  return { ok: true, message: PUSH_MESSAGES.unsubscribed, subscribed: false, removed: result.value };
}

/** Whether this device's endpoint is registered for the caller (read-only; never moves it). */
export async function pushStatusAction(endpoint: unknown): Promise<PushActionResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: PUSH_MESSAGES.sessionEnded };

  const parsed = pushEndpointSchema.safeParse(endpoint);
  if (!parsed.success) return { ok: true, subscribed: false };

  const supabase = await createClient();
  const result = await hasOwnPushSubscription(supabase, user.id, parsed.data);
  if (!result.ok) return { ok: false, message: PUSH_MESSAGES.statusFailed };
  return { ok: true, subscribed: result.value };
}

/** One fixed test notification to the caller's own devices; 1 per minute per user (server-side). */
export async function sendTestPushAction(): Promise<PushActionResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: PUSH_MESSAGES.sessionEnded };

  const supabase = await createClient();
  return sendTestPush({ supabase, userId: user.id, vapid: vapidConfig(), send: sendPush });
}
