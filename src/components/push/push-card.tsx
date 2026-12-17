"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { APP_NAME } from "@/constants/app";
import {
  pushStatusAction,
  sendTestPushAction,
  subscribePushAction,
  unsubscribePushAction,
} from "@/server/push/actions";
import type { PushActionResult } from "@/server/push/types";
import { registerServiceWorker } from "./device-push";
import {
  cardState,
  detectPushEnvironment,
  type PushCardState,
  subscriptionPayload,
  urlBase64ToUint8Array,
} from "./push-state";

const ACTIVATE_FAILED = "No pudimos activar los avisos. Inténtalo de nuevo.";
const DEACTIVATE_FAILED = "No pudimos desactivar los avisos. Revisa tu conexión e inténtalo de nuevo.";
const NETWORK_FAILED = "No pudimos conectarnos. Revisa tu conexión e inténtalo de nuevo.";

/** A Server Action call that never throws: a network failure becomes an error result. */
async function safely(call: () => Promise<PushActionResult>, message = NETWORK_FAILED): Promise<PushActionResult> {
  try {
    return await call();
  } catch {
    return { ok: false, message };
  }
}

interface Status {
  tone: "success" | "error";
  text: string;
}

/**
 * "Avisos" card (task 017c, Q15: bottom of Inicio). Permission is requested only after a tap on
 * "Activar avisos" (iOS rule). The server re-validates everything; this card only reflects state.
 */
export function PushCard({ vapidPublicKey }: { vapidPublicKey: string }) {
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
      let created = false;
      let sub = subscription.current;
      try {
        const reg = registration.current ?? (await navigator.serviceWorker.ready);
        if (!sub) {
          // First await after the tap, so Safari still sees the user gesture.
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
          });
          created = true;
        }
      } catch {
        if (Notification.permission === "denied") settle("denied", null);
        else setStatus({ tone: "error", text: ACTIVATE_FAILED });
        return;
      }
      subscription.current = sub;
      const payload = subscriptionPayload(sub.toJSON());
      const result = await safely(() => subscribePushAction(payload), ACTIVATE_FAILED);
      if (!result.ok) {
        if (created) {
          await sub.unsubscribe().catch(() => false);
          subscription.current = null;
        }
        setStatus({ tone: "error", text: result.message });
        return;
      }
      settle("on", { tone: "success", text: result.message ?? "" });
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
      const result = await safely(() => unsubscribePushAction(endpoint), DEACTIVATE_FAILED);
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
    <section className="push-card" aria-labelledby="push-card-title">
      <h2 id="push-card-title" className="section-title" ref={heading} tabIndex={-1}>
        Avisos
      </h2>

      {state === "checking" ? <p className="push-card-text">Revisando este dispositivo…</p> : null}

      {state === "unsupported" ? (
        <>
          <p className="push-card-text">Para recibir avisos, agrega {APP_NAME} a tu pantalla de inicio desde Safari.</p>
          <ol className="push-steps">
            <li>Abre esta página en Safari.</li>
            <li>
              Toca <strong>Compartir</strong> y elige <strong>Agregar a inicio</strong>.
            </li>
            <li>Abre la app desde el ícono y vuelve a esta sección.</li>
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
    </section>
  );
}
