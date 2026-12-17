import "server-only";
import { JOB_SECRET_ENV, JOB_SECRET_MAX_LENGTH, JOB_SECRET_MIN_LENGTH } from "./constants/job";
import { isPlaceholderSecret } from "./secret-rules";

/**
 * The job secret (task 017 Q10), or null when it is missing or cannot be valid (the database would
 * deny it anyway), or a .env.example placeholder. Read per call so a rotated value is picked up; never logged or returned to anyone.
 */
export function notificationsJobSecret(source: Record<string, string | undefined> = process.env): string | null {
  const value = source[JOB_SECRET_ENV];
  if (typeof value !== "string") return null;
  if (value.length < JOB_SECRET_MIN_LENGTH || value.length > JOB_SECRET_MAX_LENGTH) return null;
  if (isPlaceholderSecret(value)) return null;
  return value;
}
