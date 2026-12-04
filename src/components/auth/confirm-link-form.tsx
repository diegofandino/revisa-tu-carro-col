"use client";

import { useActionState, useEffect, useRef } from "react";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import type { ConfirmLinkParams } from "@/lib/validation/auth-confirm";
import { confirmEmailLink } from "@/server/auth/actions";
import { INITIAL_AUTH_FORM_STATE } from "@/server/auth/form-state";
import { SignOutForm } from "./sign-out-form";

/**
 * "Continuar" step of an email link. The token only travels in this same-origin POST; the server
 * re-validates every field. If the link cannot be used over the open session, the action answers
 * with a notice and a "Salir" button replaces the form.
 */
export function ConfirmLinkForm({ link }: { link: ConfirmLinkParams }) {
  const [state, action] = useActionState(confirmEmailLink, INITIAL_AUTH_FORM_STATE);
  const blocked = state.status === "error";
  const containerRef = useRef<HTMLDivElement>(null);

  // The pressed button is gone: move focus to "Salir" (the live region still announces the notice).
  useEffect(() => {
    if (blocked) containerRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [blocked]);

  return (
    <div ref={containerRef} className="auth-form">
      <FormMessage state={state} />
      {blocked ? (
        <SignOutForm />
      ) : (
        <form action={action} className="auth-form">
          <input type="hidden" name="token_hash" value={link.tokenHash} />
          <input type="hidden" name="type" value={link.type} />
          <input type="hidden" name="next" value={link.next} />
          <SubmitButton pendingLabel="Confirmando…">Continuar</SubmitButton>
        </form>
      )}
    </div>
  );
}
