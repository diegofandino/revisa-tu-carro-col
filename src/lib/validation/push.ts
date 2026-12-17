import { z } from "zod";
import {
  PUSH_AUTH_MAX,
  PUSH_AUTH_PATTERN,
  PUSH_ENDPOINT_MAX,
  PUSH_ENDPOINT_MIN,
  PUSH_ENDPOINT_PATH_JS,
  PUSH_HOST_PATTERNS,
  PUSH_P256DH_MAX,
  PUSH_P256DH_PATTERN,
} from "./constants/push";

/** Same expression as the database CHECK (host allowlist, https only, no userinfo/ports/IPs). */
export const PUSH_ENDPOINT_REGEX = new RegExp(`^https://(${PUSH_HOST_PATTERNS.join("|")})${PUSH_ENDPOINT_PATH_JS}`);

export const pushEndpointSchema = z.string().min(PUSH_ENDPOINT_MIN).max(PUSH_ENDPOINT_MAX).regex(PUSH_ENDPOINT_REGEX);

/** Only the fields the server stores; anything else the browser sends (expirationTime…) is dropped. */
export const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({
    p256dh: z.string().max(PUSH_P256DH_MAX).regex(new RegExp(PUSH_P256DH_PATTERN)),
    auth: z.string().max(PUSH_AUTH_MAX).regex(new RegExp(PUSH_AUTH_PATTERN)),
  }),
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;
