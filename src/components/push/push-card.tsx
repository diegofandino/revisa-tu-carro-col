"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { SETTINGS_SECTION_IDS } from "@/components/settings/constants/sections";
import { SettingsSection } from "@/components/settings/settings-section";
import { APP_NAME } from "@/constants/app";
import {
  pushStatusAction,
  sendTestPushAction,
  subscribePushAction,
  unsubscribePushAction,
} from "@/server/push/actions";
import { DEVICE_PUSH_MESSAGES } from "./constants/messages";
import { activateDevicePush, registerServiceWorker, safely } from "./device-push";
import { cardState, detectPushEnvironment, type PushCardState } from "./push-state";

interface Status {
  tone: "success" | "error";
  text: string;
}

/**
 * "Avisos" section of Ajustes (task 017c card, moved by 017f). Permission is requested only after a
 * tap on "Activar avisos" (iOS rule). The server re-validates everything; this only reflects state.
 */
export function PushCard({ vapidPublicKey, description }: { vapidPublicKey: string; description?: string }) {
  const [state, setState] = useState<PushCardState>("checking");
  const [status, setStatus] = useState<Status | null>(null);
  const [pending, startTransition] = useTransition();
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const subscription = useRef<PushSubscription | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const detect = useCallback(async () => {
    const env = detectPushEnvironment(window);
    if (!env.supported) {
      setState(cardState({ ...env, permission: null, subscribed: false }));
      return;
    }
    try {
      registration.current = await registerServiceWorker();
      subscription.current = await registration.current.pushManager.getSubscription();
    } catch {
      setState("unavailable");
      return;
    }
    const permission = Notification.permission;
    let subscribed = false;
    if (subscription.current && permission === "granted") {
      // Read-only check: this device may be registered for another user of the same phone.
      const endpoint = subscription.current.endpoint;
      const result = await safely(() => pushStatusAction(endpoint));
      subscribed = result.ok && result.subscribed === true;
    }
    setState(cardState({ ...env, permission, subscribed }));
  }, []);

  useEffect(() => {
    void detect();
    // Back from Ajustes (permission changed there): check again.
    const onVisible = () => {
      if (document.visibilityState === "visible") void detect();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [detect]);

  /** The pressed button disappears when the state changes: keep focus inside the card. */
  const settle = (next: PushCardState, nextStatus: Status | null) => {
    setState(next);
    setStatus(nextStatus);
    heading.current?.focus();
  };

  const activate = () =>
    startTransition(async () => {
      setStatus(null);
      const outcome = await activateDevicePush({
        registration: registration.current ?? (() => navigator.serviceWorker.ready),
        existing: subscription.current,
        vapidPublicKey,
        register: subscribePushAction,
        permission: () => Notification.permission,
      });
      if (outcome.kind === "denied") {
        settle("denied", null);
        return;
      }
      subscription.current = outcome.subscription;
      if (outcome.kind === "error") {
        setStatus({ tone: "error", text: outcome.message });
        return;
      }
      settle("on", { tone: "success", text: outcome.message });
    });

  const deactivate = () =>
    startTransition(async () => {
      setStatus(null);
      const sub = subscription.current;
      if (!sub) {
        settle("off", null);
        return;
      }
      // Server first (review F3): if the row cannot be deleted, the browser stays subscribed and the
      // card stays "on", so no orphan row keeps receiving notices for a device that looks off.
      const endpoint = sub.endpoint;
      const result = await safely(() => unsubscribePushAction(endpoint), DEVICE_PUSH_MESSAGES.deactivateFailed);
      if (!result.ok) {
        setStatus({ tone: "error", text: result.message });
        return;
      }
      await sub.unsubscribe().catch(() => false);
      subscription.current = null;
      settle("off", { tone: "success", text: result.message ?? "" });
    });

  const sendTest = () =>
    startTransition(async () => {
      setStatus(null);
      const result = await safely(() => sendTestPushAction());
      setStatus({ tone: result.ok ? "success" : "error", text: result.message ?? "" });
    });

  return (
    <SettingsSection
      id={SETTINGS_SECTION_IDS.notifications}
      title="Avisos"
      description={description}
      headingRef={heading}
    >
      {state === "checking" ? <p className="push-card-text">Revisando este dispositivo…</p> : null}

      {state === "unsupported" ? (
        <>
          <p className="push-card-text">Para recibir avisos, agrega {APP_NAME} a tu pantalla de inicio desde Safari.</p>
          <ol className="push-steps">
            <li>Abre esta página en Safari.</li>
            <li>
              Toca <strong>Compartir</strong> y elige <strong>Agregar a inicio</strong>.
            </li>
            <li>Abre la app desde el ícono y vuelve a Ajustes.</li>
          </ol>
        </>
      ) : null}

      {state === "update-os" ? (
        <p className="push-card-text">
          Tu versión de iOS no permite avisos. Actualiza a iOS 16.4 o posterior para recibirlos.
        </p>
      ) : null}

      {state === "unavailable" ? (
        <p className="push-card-text">No pudimos preparar los avisos en este dispositivo. Recarga la página.</p>
      ) : null}

      {state === "off" ? (
        <>
          <p className="push-card-text">Te avisamos en este dispositivo cuando se acerque un mantenimiento.</p>
          <button type="button" className="btn-primary" onClick={activate} disabled={pending} aria-disabled={pending}>
            {pending ? "Activando…" : "Activar avisos"}
          </button>
        </>
      ) : null}

      {state === "denied" ? (
        <p className="push-card-text">
          Bloqueaste los avisos para esta app. Para activarlos, abre <strong>Ajustes</strong> →{" "}
          <strong>Notificaciones</strong> → <strong>{APP_NAME}</strong> y activa{" "}
          <strong>Permitir notificaciones</strong>. Luego vuelve aquí.
        </p>
      ) : null}

      {state === "on" ? (
        <>
          <p className="push-card-text">
            <span aria-hidden="true">✓ </span>Avisos activados en este dispositivo
          </p>
          <div className="push-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={sendTest}
              disabled={pending}
              aria-disabled={pending}
            >
              Enviar aviso de prueba
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={deactivate}
              disabled={pending}
              aria-disabled={pending}
            >
              Desactivar
            </button>
          </div>
        </>
      ) : null}

      {/* Persistent polite live region (never re-mounted), like FormMessage. */}
      <div role="status" aria-live="polite" aria-atomic="true">
        {status?.text ? (
          <p
            className={
              status.tone === "error" ? "form-message form-message-error" : "form-message form-message-success"
            }
          >
            <span aria-hidden="true">{status.tone === "error" ? "⚠︎ " : "✓ "}</span>
            {status.text}
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}
