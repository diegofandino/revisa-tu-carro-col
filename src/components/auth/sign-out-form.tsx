"use client";

import { DeviceSignOutForm } from "./device-sign-out-form";

/** Full-width "Salir" for auth pages (the panel header has its own compact button). */
export function SignOutForm() {
  return (
    <DeviceSignOutForm className="auth-form">
      {(pending) => (
        <button type="submit" className="btn-primary" disabled={pending} aria-disabled={pending}>
          {pending ? "Saliendo…" : "Salir"}
        </button>
      )}
    </DeviceSignOutForm>
  );
}
