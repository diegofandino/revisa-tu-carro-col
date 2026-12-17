"use client";

import { LogOutIcon } from "@/components/layout/log-out-icon";
import { DeviceSignOutForm } from "./device-sign-out-form";

/** "Salir" in Ajustes → Cuenta (task 017f, Q21): full-width, device-aware (017c, Q14). */
export function SettingsSignOutForm() {
  return (
    <DeviceSignOutForm className="settings-sign-out">
      {(pending) => (
        <button type="submit" className="btn-secondary" disabled={pending} aria-disabled={pending}>
          <LogOutIcon />
          {pending ? "Saliendo…" : "Salir"}
        </button>
      )}
    </DeviceSignOutForm>
  );
}
