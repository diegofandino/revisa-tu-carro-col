"use server";

import { redirect } from "next/navigation";
import { ROUTES } from "@/constants/routes";
import { safeNextPath } from "@/lib/security/safe-redirect";
import { createIsolatedAuthClient } from "@/lib/supabase/isolated";
import { createClient } from "@/lib/supabase/server";
import { fieldErrorsFrom, recoverSchema, resetPasswordSchema, signInSchema, signUpSchema } from "@/lib/validation/auth";
import { confirmMode, parseConfirmParams } from "@/lib/validation/auth-confirm";
import { pushEndpointSchema } from "@/lib/validation/push";
import { deleteOwnPushSubscription } from "@/server/repositories/push-subscriptions";
import { SESSION_LINK_NOTICE } from "./constants/confirm";
import { PUSH_ENDPOINT_FIELD } from "./constants/sign-out";
import { authErrorMessage, isRateLimit } from "./errors";
import type { AuthFormState } from "./form-state";

const INVALID_FIELDS = "Revisa los campos marcados.";
// Fixed, non-reflective error code: never put provider messages in the URL.
const LINK_ERROR_PATH = `${ROUTES.signIn}?error=enlace`;

function text(formData: FormData, key: string): string | null {
  const value = formData.get(key);
  return typeof value === "string" ? value : null;
}

export async function signIn(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = text(formData, "email") ?? "";
  const parsed = signInSchema.safeParse({ email, password: text(formData, "password") });
  if (!parsed.success) {
    return { status: "error", message: INVALID_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error), email };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { status: "error", message: authErrorMessage(error.code), email: parsed.data.email };

  redirect(safeNextPath(text(formData, "next")));
}

export async function signUp(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = text(formData, "email") ?? "";
  const parsed = signUpSchema.safeParse({
    email,
    password: text(formData, "password"),
  });
  if (!parsed.success) {
    return { status: "error", message: INVALID_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error), email };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signUp({ email: parsed.data.email, password: parsed.data.password });
  // With email confirmation on, Supabase answers the same for new and existing emails; so do we.
  if (error && (isRateLimit(error.code) || error.code === "weak_password" || error.code === "signup_disabled")) {
    return { status: "error", message: authErrorMessage(error.code), email: parsed.data.email };
  }
  return {
    status: "success",
    message: "Te enviamos un correo para confirmar tu cuenta. Abre el enlace y luego ingresa con tu contraseña.",
  };
}

export async function requestPasswordReset(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = text(formData, "email") ?? "";
  const parsed = recoverSchema.safeParse({ email });
  if (!parsed.success) {
    return { status: "error", message: INVALID_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error), email };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email);
  if (error && isRateLimit(error.code)) {
    return { status: "error", message: authErrorMessage(error.code), email: parsed.data.email };
  }
  // Same answer whether or not the account exists.
  return {
    status: "success",
    message: "Si existe una cuenta con ese correo, te enviamos un enlace para restablecer la contraseña.",
  };
}

export async function updatePassword(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = resetPasswordSchema.safeParse({ password: text(formData, "password") });
  if (!parsed.success) {
    return { status: "error", message: INVALID_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  }

  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) return { status: "error", message: authErrorMessage("session_not_found") };

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return { status: "error", message: authErrorMessage(error.code) };

  redirect(ROUTES.dashboard);
}

/**
 * Signs out. When the browser sends this device's push endpoint (it unsubscribed the device first,
 * task 017c Q14), the caller's own row for it is deleted while the session is still valid, so a
 * shared phone stops receiving the previous user's notices. RLS limits the delete to own rows.
 */
export async function signOut(formData?: FormData): Promise<void> {
  const supabase = await createClient();
  const endpoint = pushEndpointSchema.safeParse(formData?.get(PUSH_ENDPOINT_FIELD));
  if (endpoint.success) {
    const { data } = await supabase.auth.getClaims();
    const userId = data?.claims?.sub;
    if (userId) {
      const removed = await deleteOwnPushSubscription(supabase, userId, endpoint.data);
      if (!removed.ok) console.warn("auth/sign-out: could not delete this device's push subscription");
    }
  }
  await supabase.auth.signOut({ scope: "local" });
  redirect(ROUTES.signIn);
}

/**
 * Second step of the email link (confirmation / recovery, token_hash flow): the GET page only
 * renders a "Continuar" form, so scanners and prefetchers never consume the one-time token.
 * Never replaces a session already open in this browser with another account's.
 */
export async function confirmEmailLink(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const params = parseConfirmParams({
    tokenHash: formData.get("token_hash"),
    type: formData.get("type"),
    next: formData.get("next"),
  });
  if (!params) redirect(LINK_ERROR_PATH);

  const supabase = await createClient();
  const { data: claims, error: claimsError } = await supabase.auth.getClaims();
  const currentUserId = claims?.claims?.sub ?? null;
  const mode = confirmMode({ userId: currentUserId, error: claimsError !== null });

  // One notice for every signed-in failure (other account, invalid or expired token, unreadable
  // session): it must not reveal whether the token was valid.
  const sessionNotice: AuthFormState = { status: "error", message: SESSION_LINK_NOTICE };
  if (mode === "refuse") return sessionNotice;

  if (mode === "verify") {
    const { error } = await supabase.auth.verifyOtp({ type: params.type, token_hash: params.tokenHash });
    if (error) redirect(LINK_ERROR_PATH);
    redirect(params.next);
  }

  // Signed in: verify apart from the cookies, and keep the new session only for the same user.
  const isolated = createIsolatedAuthClient();
  const { data, error } = await isolated.auth.verifyOtp({ type: params.type, token_hash: params.tokenHash });
  if (error || !data.session) return sessionNotice;
  if (data.session.user.id !== currentUserId) {
    // Revoke the other account's new session; the browser's own session was never touched.
    const { error: revokeError } = await isolated.auth.signOut({ scope: "local" });
    if (revokeError) console.warn("auth/confirm: could not revoke a foreign session from an email link");
    return sessionNotice;
  }
  const { error: setError } = await supabase.auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
  if (setError) return sessionNotice;
  redirect(params.next);
}
