/**
 * Push subscription bounds. Must match the push_subscriptions CHECKs in
 * supabase/migrations/20261216120000_notifications.sql exactly (pinned by push.test.ts).
 */
export const PUSH_ENDPOINT_MIN = 12;
export const PUSH_ENDPOINT_MAX = 1000;

/**
 * Known push-service hosts (SSRF guard: the server POSTs to the endpoint), as the PostgreSQL regex
 * fragments of the CHECK, in the same order.
 */
export const PUSH_HOST_PATTERNS = [
  "fcm\\.googleapis\\.com",
  "updates\\.push\\.services\\.mozilla\\.com",
  "([a-z0-9-]+\\.)+push\\.apple\\.com",
  "([a-z0-9-]+\\.)+notify\\.windows\\.com",
] as const;

/** Path part after the host, in PostgreSQL syntax (POSIX class) and its JavaScript equivalent. */
export const PUSH_ENDPOINT_PATH_PG = "/[^[:space:]]*$";
export const PUSH_ENDPOINT_PATH_JS = "/\\S*$";

/** Base64url P-256 public key (65 bytes = 87 chars, optional padding) and 16-byte auth secret. */
export const PUSH_P256DH_PATTERN = "^[A-Za-z0-9_-]{87}=?$";
export const PUSH_AUTH_PATTERN = "^[A-Za-z0-9_-]{22}(==)?$";
/** Upper bounds checked before any work (pre-checks of register_push_subscription, 017c migration). */
export const PUSH_P256DH_MAX = 88;
export const PUSH_AUTH_MAX = 24;

/** Max subscriptions per user (push_subscriptions_before_insert trigger). */
export const PUSH_SUBSCRIPTION_LIMIT = 10;
