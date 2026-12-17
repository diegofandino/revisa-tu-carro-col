import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { CRON_SECRET_ENV, CRON_SECRET_MIN_LENGTH } from "./constants/job";
import { isPlaceholderSecret } from "./secret-rules";

/**
 * Vercel's `CRON_SECRET` (sent by the scheduler as `Authorization: Bearer <secret>`), or null when it
 * is missing, too short to be a random secret, or a .env.example placeholder. Read per call; never
 * logged or returned.
 */
export function cronSecret(source: Record<string, string | undefined> = process.env): string | null {
  const value = source[CRON_SECRET_ENV];
  if (typeof value !== "string" || value.length < CRON_SECRET_MIN_LENGTH || isPlaceholderSecret(value)) return null;
  return value;
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

/**
 * True only for `Bearer <secret>`. Both sides are hashed first, so the comparison is constant-time
 * and always on equal-length buffers (a header of another length neither throws nor leaks its length).
 */
export function isAuthorizedCronRequest(authorization: string | null, secret: string): boolean {
  if (authorization === null) return false;
  return timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`));
}
