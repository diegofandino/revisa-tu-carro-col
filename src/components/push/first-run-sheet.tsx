"use client";

import { type PointerEvent, type SyntheticEvent, useEffect, useId, useRef, useState, useTransition } from "react";
import { subscribePushAction } from "@/server/push/actions";
import { FIRST_RUN_DECIDED } from "./constants/first-run";
import { activateDevicePush, registerServiceWorker } from "./device-push";
import { markShownThisSession, readSnooze, shouldShowFirstRun, wasShownThisSession, writeSnooze } from "./first-run";
import { detectPushEnvironment } from "./push-state";

/** Announced on Inicio after the iOS dialog was answered "No permitir". */
const DENIED_NOTE = "No activaste los avisos. Puedes hacerlo más tarde en Ajustes.";

const localStore = () => window.localStorage;
const sessionStore = () => window.sessionStorage;

/** Light dismiss (`closedby="any"`) where the browser has it natively; Safari needs the fallback below. */
const LIGHT_DISMISS = { closedby: "any" } as const;

/** Whether a pointer event happened outside the dialog box (the backdrop). */
function outside(event: PointerEvent<HTMLDialogElement>): boolean {
  const r = event.currentTarget.getBoundingClientRect();
  return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
}

/**
 * First-run notifications sheet on Inicio (task 017f). Offered once when the installed app opens and
 * notifications were never decided on this device; "Ahora no" (also Escape, back gesture or a tap on
 * the backdrop) hides it here for 30 days. "Activar avisos" is the tap that lets iOS show its own
 * permission dialog. The decision logic lives in first-run.ts.
 */
export function FirstRunSheet({ vapidPublicKey }: { vapidPublicKey: string }) {
  const [candidate, setCandidate] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState<{ tone: "success" | "info"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const pressedOutside = useRef(false);
  /** Set synchronously on the tap (state from useTransition lags a render): blocks every dismissal. */
  const activating = useRef(false);
  const titleId = useId();
  const textId = useId();

  useEffect(() => {
    let cancelled = false;
    const facts = () => {
      const env = detectPushEnvironment(window);
      return {
        ...env,
        vapidConfigured: vapidPublicKey !== "",
        permission: env.supported ? Notification.permission : null,
        hasSubscription: false,
        snoozedAt: readSnooze(localStore),
        shownThisSession: wasShownThisSession(sessionStore),
        now: Date.now(),
      };
    };
    void (async () => {
      // Cheap checks first: outside the installed app nothing is registered or fetched.
      if (!shouldShowFirstRun(facts())) return;
      try {
        // Registered AND active before the tap (review F1): subscribe() on a worker that is still
        // installing throws InvalidStateError, and after the tap subscribe() must be the first await
        // (iOS gesture rule). `ready` never resolves if the worker cannot activate: no sheet then.
        await registerServiceWorker();
        const reg = await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        if (cancelled) return;
        registration.current = reg;
        if (!shouldShowFirstRun({ ...facts(), hasSubscription: existing !== null })) return;
      } catch {
        return;
      }
      markShownThisSession(sessionStore);
      setCandidate(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [vapidPublicKey]);

  useEffect(() => {
    const el = dialog.current;
    if (!candidate || !el || el.open) return;
    el.showModal();
    // Explicit, not `autoFocus`: React focuses on mount, before the dialog is open.
    primary.current?.focus();
  }, [candidate]);

  // The button was disabled while pending (focus fell to the dialog): give it back after an error.
  useEffect(() => {
    if (error && !pending) primary.current?.focus();
  }, [error, pending]);

  /**
   * Every way of closing ends here; anything but a decision counts as "Ahora no". A close that still
   * slips through while activating (repeated Escape without user activation cannot be cancelled) is
   * not a snooze: the activation result decides (review F2).
   */
  const onClose = () => {
    const el = dialog.current;
    const decided = el?.returnValue === FIRST_RUN_DECIDED;
    if (el) el.returnValue = "";
    if (!decided && !activating.current) writeSnooze(localStore, Date.now());
    setCandidate(false);
  };

  /** Escape, back gesture and native light dismiss: refused while the activation is in flight (F2). */
  const onCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    if (activating.current) event.preventDefault();
  };

  // Fallback light dismiss where `closedby` is missing (Safari): press and release on the backdrop.
  const nativeLightDismiss = () =>
    typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;
  const onPointerDown = (event: PointerEvent<HTMLDialogElement>) => {
    pressedOutside.current = !nativeLightDismiss() && outside(event);
  };
  const onPointerUp = (event: PointerEvent<HTMLDialogElement>) => {
    if (pressedOutside.current && !activating.current && outside(event)) event.currentTarget.close();
    pressedOutside.current = false;
  };

  const activate = () => {
    if (activating.current) return;
    activating.current = true;
    startTransition(async () => {
      setError("");
      const outcome = await activateDevicePush({
        registration: registration.current ?? (() => navigator.serviceWorker.ready),
        existing: null,
        vapidPublicKey,
        register: subscribePushAction,
        permission: () => Notification.permission,
      });
      if (outcome.kind === "error") {
        activating.current = false;
        setError(outcome.message);
        return;
      }
      setAnnouncement(
        outcome.kind === "on" ? { tone: "success", text: outcome.message } : { tone: "info", text: DENIED_NOTE },
      );
      dialog.current?.close(FIRST_RUN_DECIDED);
      activating.current = false;
    });
  };

  return (
    <>
      {/* Persistent polite live region on the page: the result is read once the sheet is gone. */}
      <div role="status" aria-live="polite" aria-atomic="true">
        {announcement ? (
          <p className={announcement.tone === "success" ? "form-message form-message-success" : "notice"}>
            {announcement.tone === "success" ? <span aria-hidden="true">✓ </span> : null}
            {announcement.text}
          </p>
        ) : null}
      </div>

      {candidate ? (
        <dialog
          ref={dialog}
          {...LIGHT_DISMISS}
          aria-labelledby={titleId}
          aria-describedby={textId}
          className="sheet-dialog"
          onClose={onClose}
          onCancel={onCancel}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
        >
          <h2 id={titleId} className="section-title">
            ¿Te avisamos cuando se acerque un mantenimiento?
          </h2>
          <p id={textId} className="sheet-text">
            Te enviamos un aviso a este dispositivo cuando un mantenimiento esté por vencer o se haya vencido. Al tocar
            Activar avisos, tu teléfono te pedirá permiso. Puedes cambiarlo cuando quieras en Ajustes.
          </p>
          <div role="status" aria-live="polite" aria-atomic="true">
            {error ? (
              <p className="form-message form-message-error">
                <span aria-hidden="true">⚠︎ </span>
                {error}
              </p>
            ) : null}
          </div>
          <div className="dialog-actions">
            <button
              ref={primary}
              type="button"
              className="btn-primary"
              onClick={activate}
              disabled={pending}
              aria-disabled={pending}
            >
              {pending ? "Activando…" : "Activar avisos"}
            </button>
            <form method="dialog">
              <button type="submit" className="btn-secondary" value="later" disabled={pending} aria-disabled={pending}>
                Ahora no
              </button>
            </form>
          </div>
        </dialog>
      ) : null}
    </>
  );
}
