"use client";

import { type FormEvent, type ReactNode, useRef, useState, useTransition } from "react";
import { browserSubscription, cleanUpDeviceForSignOut } from "@/components/push/device-push";
import { signOut } from "@/server/auth/actions";
import { PUSH_ENDPOINT_FIELD } from "@/server/auth/constants/sign-out";
import { unsubscribePushAction } from "@/server/push/actions";

/**
 * "Salir" form (task 017c, Q14): before ending the session, the server deletes the caller's row for
 * this device and the browser is unsubscribed only if that row was the caller's (review F3), so a
 * shared phone stops receiving the previous user's notices without breaking another user's. Capped
 * at 3 s; sign-out always proceeds. Without JavaScript the plain form action still signs out.
 */
export function DeviceSignOutForm({
  className,
  children,
}: {
  className?: string;
  /** Static content, or a function of `pending` (device cleanup or sign-out in flight). */
  children: ReactNode | ((pending: boolean) => ReactNode);
}) {
  const [signingOut, startTransition] = useTransition();
  const [cleaning, setCleaning] = useState(false);
  const busy = useRef(false);
  const pending = cleaning || signingOut;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setCleaning(true);
    const formData = new FormData(event.currentTarget);
    void cleanUpDeviceForSignOut({ getSubscription: browserSubscription, removeOnServer: unsubscribePushAction }).then(
      (endpoint) => {
        setCleaning(false);
        formData.set(PUSH_ENDPOINT_FIELD, endpoint ?? "");
        startTransition(async () => {
          try {
            await signOut(formData);
          } finally {
            // signOut redirects on success; reaching here means it failed and the user may retry.
            busy.current = false;
          }
        });
      },
    );
  };

  return (
    <form action={signOut} onSubmit={onSubmit} className={className} aria-busy={pending}>
      <input type="hidden" name={PUSH_ENDPOINT_FIELD} defaultValue="" />
      {typeof children === "function" ? children(pending) : children}
    </form>
  );
}
