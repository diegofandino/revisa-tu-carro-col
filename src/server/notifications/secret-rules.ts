import { PLACEHOLDER_SECRET_MARKER, PLACEHOLDER_SECRET_PREFIX } from "./constants/job";

/**
 * True for the obviously fake values of `.env.example` (review F1): a copied example file must never
 * work as a real secret, so the job and the route fail closed instead.
 */
export function isPlaceholderSecret(value: string): boolean {
  return value.startsWith(PLACEHOLDER_SECRET_PREFIX) || value.includes(PLACEHOLDER_SECRET_MARKER);
}
