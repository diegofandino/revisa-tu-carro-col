import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PUSH_SUBSCRIPTION_LIMIT } from "@/lib/validation/constants/push";
import type { PushSubscriptionInput } from "@/lib/validation/push";
import type { DbError } from "@/server/db-errors";

type Result<T> = { ok: true; value: T } | { ok: false; error: DbError };

export interface StoredPushSubscription {
  id: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Registers this device for the signed-in user (task 017c, Q14): the definer function moves an
 * endpoint registered by another user on the same browser and keeps the 10-per-user cap.
 */
export async function registerPushSubscription(
  supabase: SupabaseClient,
  input: PushSubscriptionInput,
): Promise<Result<string>> {
  const { data, error } = await supabase.rpc("register_push_subscription", {
    p_endpoint: input.endpoint,
    p_p256dh: input.keys.p256dh,
    p_auth: input.keys.auth,
  });
  if (error) return { ok: false, error };
  return { ok: true, value: data as string };
}

/**
 * Deletes the caller's own row for this endpoint (RLS: own rows only; another user's row is
 * untouched). The value is true when a row of the caller was deleted, false when there was none
 * (e.g. the device now belongs to another user of the phone).
 */
export async function deleteOwnPushSubscription(
  supabase: SupabaseClient,
  userId: string,
  endpoint: string,
): Promise<Result<boolean>> {
  const { data, error } = await supabase
    .from("push_subscriptions")
    .delete()
    .eq("user_id", userId)
    .eq("endpoint", endpoint)
    .select("id");
  if (error) return { ok: false, error };
  return { ok: true, value: (data ?? []).length > 0 };
}

export async function deleteOwnPushSubscriptionById(
  supabase: SupabaseClient,
  userId: string,
  id: string,
): Promise<Result<null>> {
  const { error } = await supabase.from("push_subscriptions").delete().eq("user_id", userId).eq("id", id);
  if (error) return { ok: false, error };
  return { ok: true, value: null };
}

/** Whether this endpoint is registered for the caller (not for another user of the device). */
export async function hasOwnPushSubscription(
  supabase: SupabaseClient,
  userId: string,
  endpoint: string,
): Promise<Result<boolean>> {
  const { data, error } = await supabase
    .from("push_subscriptions")
    .select("id")
    .eq("user_id", userId)
    .eq("endpoint", endpoint)
    .limit(1);
  if (error) return { ok: false, error };
  return { ok: true, value: (data ?? []).length > 0 };
}

/** The caller's subscriptions (at most the per-user cap). */
export async function listOwnPushSubscriptions(
  supabase: SupabaseClient,
  userId: string,
): Promise<Result<StoredPushSubscription[]>> {
  const { data, error } = await supabase
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(PUSH_SUBSCRIPTION_LIMIT)
    .returns<SubscriptionRow[]>();
  if (error) return { ok: false, error };
  return {
    ok: true,
    value: (data ?? []).map((r) => ({ id: r.id, endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } })),
  };
}

/** Durable 1-per-minute limit for the test notification: true when the caller may send now. */
export async function claimPushTestSend(supabase: SupabaseClient): Promise<Result<boolean>> {
  const { data, error } = await supabase.rpc("claim_push_test_send");
  if (error) return { ok: false, error };
  return { ok: true, value: data === true };
}
