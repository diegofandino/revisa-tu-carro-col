/**
 * First-run notifications sheet (task 017f): when to offer it, and its snooze storage. Pure logic
 * (storage is passed in), so every condition and the 30-day boundary are unit-tested without a browser.
 */
import { FIRST_RUN_SHOWN_KEY, FIRST_RUN_SNOOZE_KEY, FIRST_RUN_SNOOZE_MS } from "./constants/first-run";

export interface FirstRunFacts {
  /** Running as the installed app (display-mode standalone). */
  standalone: boolean;
  /** Service worker + PushManager + Notification present. */
  supported: boolean;
  /** The server has a complete VAPID config (the page passes a public key only then). */
  vapidConfigured: boolean;
  permission: NotificationPermission | null;
  /** This browser already has a push subscription. */
  hasSubscription: boolean;
  /** Last "Ahora no" on this device (ms), or null. */
  snoozedAt: number | null;
  /** Already shown in this session. */
  shownThisSession: boolean;
  now: number;
}

/** Whether "Ahora no" still applies: less than 30 days ago. A future timestamp is ignored. */
export function isSnoozed(snoozedAt: number | null, now: number): boolean {
  if (snoozedAt === null || snoozedAt > now) return false;
  return now - snoozedAt < FIRST_RUN_SNOOZE_MS;
}

/** Every condition of §2 must hold; anything unknown means "do not show". */
export function shouldShowFirstRun(facts: FirstRunFacts): boolean {
  return (
    facts.standalone &&
    facts.supported &&
    facts.vapidConfigured &&
    facts.permission === "default" &&
    !facts.hasSubscription &&
    !facts.shownThisSession &&
    !isSnoozed(facts.snoozedAt, facts.now)
  );
}

/** The parts of Storage used here (a structural type, so tests pass a plain object). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** A storage getter: reading `window.localStorage` itself can throw (blocked storage). */
export type StoreGetter = () => KeyValueStore | null | undefined;

function safeStore(get: StoreGetter): KeyValueStore | null {
  try {
    return get() ?? null;
  } catch {
    return null;
  }
}

/** The stored snooze timestamp; blocked storage or a corrupt value reads as "not snoozed". */
export function readSnooze(get: StoreGetter): number | null {
  try {
    const raw = safeStore(get)?.getItem(FIRST_RUN_SNOOZE_KEY);
    if (raw == null || !/^\d{1,16}$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Saves "Ahora no"; returns false when storage is blocked or full (never throws). */
export function writeSnooze(get: StoreGetter, now: number): boolean {
  try {
    const store = safeStore(get);
    if (!store) return false;
    store.setItem(FIRST_RUN_SNOOZE_KEY, String(Math.trunc(now)));
    return true;
  } catch {
    return false;
  }
}

/**
 * Session memory: sessionStorage when available, plus an in-memory flag (blocked storage still never
 * shows the sheet twice while the app stays open).
 */
let shownInMemory = false;

export function wasShownThisSession(get: StoreGetter): boolean {
  if (shownInMemory) return true;
  try {
    return safeStore(get)?.getItem(FIRST_RUN_SHOWN_KEY) === "1";
  } catch {
    return false;
  }
}

export function markShownThisSession(get: StoreGetter): void {
  shownInMemory = true;
  try {
    safeStore(get)?.setItem(FIRST_RUN_SHOWN_KEY, "1");
  } catch {
    // Blocked storage: the in-memory flag still covers this session.
  }
}

/** Tests only: forget the in-memory flag. */
export function resetFirstRunMemoryForTests(): void {
  shownInMemory = false;
}
