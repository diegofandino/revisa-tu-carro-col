import type { EmailOtpType } from "@supabase/supabase-js";
import { ROUTES } from "@/constants/routes";
import { safeNextPath } from "@/lib/security/safe-redirect";

/**
 * Only the link types our email templates send. No email_change: there is no template or UI for it
 * yet, so it stays out of the attack surface until there is.
 */
const ALLOWED_TYPES = ["email", "signup", "recovery"] as const satisfies readonly EmailOtpType[];
const TOKEN_HASH_MAX_LENGTH = 512;

export type ConfirmLinkType = (typeof ALLOWED_TYPES)[number];

export interface ConfirmLinkParams {
  tokenHash: string;
  type: ConfirmLinkType;
  /** Same-origin path to go to after verifying (falls back per link type). */
  next: string;
}

/** How the confirm step may treat a link, given the session already in this browser. */
export type ConfirmMode =
  /** No session: verify and start the session from the link. */
  | "verify"
  /** Signed in: verify without touching the session; keep the result only for the same user. */
  | "verify-same-user"
  /** The session could not be read: fail closed and never verify. */
  | "refuse";

function isAllowedType(value: unknown): value is ConfirmLinkType {
  return typeof value === "string" && (ALLOWED_TYPES as readonly string[]).includes(value);
}

/**
 * Validates the email-link parameters (from the URL or the confirm form). Untrusted input:
 * anything but single strings is rejected. Returns null when the link cannot be valid.
 */
export function parseConfirmParams(input: {
  tokenHash: unknown;
  type: unknown;
  next: unknown;
}): ConfirmLinkParams | null {
  const { tokenHash, type } = input;
  if (typeof tokenHash !== "string" || tokenHash.length === 0 || tokenHash.length > TOKEN_HASH_MAX_LENGTH) return null;
  if (!isAllowedType(type)) return null;
  const fallback = type === "recovery" ? ROUTES.resetPassword : ROUTES.dashboard;
  return { tokenHash, type, next: safeNextPath(input.next, fallback) };
}

/**
 * We cannot know whose token it is before verifying, so with a session open the link is verified
 * apart from the cookies and kept only if it belongs to the signed-in user. An unreadable session
 * (an error, not just "no session") never reaches verification.
 */
export function confirmMode(session: { userId: string | null; error: boolean }): ConfirmMode {
  if (session.error) return "refuse";
  return session.userId === null ? "verify" : "verify-same-user";
}
