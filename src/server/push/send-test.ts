import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pushEndpointSchema } from "@/lib/validation/push";
import {
  claimPushTestSend,
  deleteOwnPushSubscriptionById,
  listOwnPushSubscriptions,
} from "@/server/repositories/push-subscriptions";
import { PUSH_MESSAGES } from "./constants/messages";
import { TEST_PUSH_PAYLOAD, TEST_SEND_DEADLINE_MS } from "./constants/test-push";
import type { PushActionResult } from "./types";
import type { VapidConfig } from "./vapid";
import type { PushSendOutcome, sendPush } from "./web-push";

export interface SendTestPushDeps {
  supabase: SupabaseClient;
  userId: string;
  vapid: VapidConfig | null;
  send: typeof sendPush;
  /** Overridable in tests. */
  deadlineMs?: number;
}

/**
 * Sends the fixed test notification to the caller's own subscriptions only (RLS + explicit user
 * filter), at most once per minute per user (durable claim in the database, checked before any
 * send). Devices (at most 10) are sent to in parallel within one overall deadline. A 404/410 from
 * the push service deletes that subscription.
 */
export async function sendTestPush({
  supabase,
  userId,
  vapid,
  send,
  deadlineMs = TEST_SEND_DEADLINE_MS,
}: SendTestPushDeps): Promise<PushActionResult> {
  if (!vapid) return { ok: false, message: PUSH_MESSAGES.notConfigured };

  const subscriptions = await listOwnPushSubscriptions(supabase, userId);
  if (!subscriptions.ok) return { ok: false, message: PUSH_MESSAGES.testFailed };
  if (subscriptions.value.length === 0) return { ok: false, message: PUSH_MESSAGES.noSubscription };

  const claim = await claimPushTestSend(supabase);
  if (!claim.ok) return { ok: false, message: PUSH_MESSAGES.testFailed };
  if (!claim.value) return { ok: false, message: PUSH_MESSAGES.rateLimited };

  // SSRF guard (review F4): the stored endpoint is re-checked against the same host allowlist before
  // the server POSTs to it, even though the table CHECK enforces it too.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<PushSendOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ status: "failed", code: "deadline" }), deadlineMs);
  });
  const outcomes = await Promise.all(
    subscriptions.value.map((subscription) =>
      pushEndpointSchema.safeParse(subscription.endpoint).success
        ? Promise.race([send(subscription, TEST_PUSH_PAYLOAD, vapid), deadline])
        : Promise.resolve<PushSendOutcome>({ status: "failed", code: "invalid_endpoint" }),
    ),
  ).finally(() => clearTimeout(timer));

  let sent = 0;
  let gone = 0;
  for (const [index, outcome] of outcomes.entries()) {
    if (outcome.status === "sent") {
      sent += 1;
    } else if (outcome.status === "gone") {
      gone += 1;
      const removed = await deleteOwnPushSubscriptionById(supabase, userId, subscriptions.value[index].id);
      if (!removed.ok) console.warn("push/test: could not delete an expired subscription");
    } else {
      // Short code only: never the endpoint, payload or provider message.
      console.warn(`push/test: send failed (${outcome.code})`);
    }
  }

  if (sent > 0) return { ok: true, message: PUSH_MESSAGES.testSent };
  if (gone === subscriptions.value.length) return { ok: false, message: PUSH_MESSAGES.testGone };
  return { ok: false, message: PUSH_MESSAGES.testFailed };
}
