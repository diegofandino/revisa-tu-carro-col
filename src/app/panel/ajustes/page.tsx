import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SettingsSignOutForm } from "@/components/auth/settings-sign-out-form";
import { PushCard } from "@/components/push/push-card";
import { NOTIFICATIONS_EXPLAINER, SETTINGS_SECTION_IDS } from "@/components/settings/constants/sections";
import { SettingsSection } from "@/components/settings/settings-section";
import { APP_NAME } from "@/constants/app";
import { ROUTES } from "@/constants/routes";
import { getCurrentUser } from "@/server/auth/session";
import { PUSH_MESSAGES } from "@/server/push/constants/messages";
import { pushPublicKey } from "@/server/push/vapid";

export const metadata: Metadata = { title: `Ajustes | ${APP_NAME}` };

/**
 * Upper bound (seconds) for this page and its Server Actions, incl. "Enviar aviso de prueba"
 * (task 017c, review F4): the test send has a 15 s overall deadline plus a few database calls.
 */
export const maxDuration = 30;

/**
 * Ajustes (task 017f, Q19): one section per topic. Avisos = the 017c card (hidden behind a notice when
 * the server has no complete VAPID config: fail safe); Cuenta = the email and the device-aware Salir.
 */
export default async function SettingsPage() {
  // The panel layout gates too; checked again here (memoized per request, React cache), so the page
  // never renders for an anonymous visitor on its own.
  const user = await getCurrentUser();
  if (!user) redirect(`${ROUTES.signIn}?next=${encodeURIComponent(ROUTES.settings)}`);
  const vapidPublicKey = pushPublicKey();

  return (
    <>
      <p className="auth-links">
        <Link href={ROUTES.dashboard}>← Mis vehículos</Link>
      </p>
      <h1 className="panel-title">Ajustes</h1>

      <div className="settings-list">
        {vapidPublicKey ? (
          <PushCard vapidPublicKey={vapidPublicKey} description={NOTIFICATIONS_EXPLAINER} />
        ) : (
          <SettingsSection id={SETTINGS_SECTION_IDS.notifications} title="Avisos">
            <p className="push-card-text">{PUSH_MESSAGES.notConfigured}</p>
          </SettingsSection>
        )}

        <SettingsSection id={SETTINGS_SECTION_IDS.account} title="Cuenta">
          {user.email ? (
            <p className="settings-account">
              <span className="settings-account-label">Ingresaste como</span>
              <span className="settings-account-email">{user.email}</span>
            </p>
          ) : null}
          <SettingsSignOutForm />
          <p className="field-hint">Al salir, este dispositivo deja de recibir tus avisos.</p>
        </SettingsSection>
      </div>
    </>
  );
}
