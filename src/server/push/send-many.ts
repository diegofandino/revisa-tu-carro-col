import "server-only";
import { pushEndpointSchema } from "@/lib/validation/push";
import type { VapidConfig } from "./vapid";
import type { PushPayload, PushSendOptions, PushSendOutcome, PushTarget, sendPush } from "./web-push";

/**
 * Sends one payload to several devices of the same user in parallel, within one overall deadline
 * (017c review F4, reused by the daily job). Every stored endpoint is re-checked against the push-host
 * allowlist before the server POSTs to it (SSRF guard, even though the table CHECK enforces it too).
 * Outcomes are returned in the order of `targets`.
 */
export async function sendToDevices(
  targets: readonly PushTarget[],
  payload: PushPayload,
  vapid: VapidConfig,
  send: typeof sendPush,
  deadlineMs: number,
  options?: PushSendOptions,
): Promise<PushSendOutcome[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<PushSendOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ status: "failed", code: "deadline" }), Math.max(0, deadlineMs));
  });
  return Promise.all(
    targets.map((target) =>
      pushEndpointSchema.safeParse(target.endpoint).success
        ? Promise.race([options ? send(target, payload, vapid, options) : send(target, payload, vapid), deadline])
        : Promise.resolve<PushSendOutcome>({ status: "failed", code: "invalid_endpoint" }),
    ),
  ).finally(() => clearTimeout(timer));
}
