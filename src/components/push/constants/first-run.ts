/** "Ahora no" hides the first-run sheet on this device for this long (task 017f, Q20). */
export const FIRST_RUN_SNOOZE_DAYS = 30;
export const FIRST_RUN_SNOOZE_MS = FIRST_RUN_SNOOZE_DAYS * 24 * 60 * 60 * 1000;

/** localStorage key: only the snooze timestamp (ms since epoch), no personal data. */
export const FIRST_RUN_SNOOZE_KEY = "rtc:first-run-push:snoozed-at";

/** sessionStorage key: the sheet was already shown in this session (never twice per session). */
export const FIRST_RUN_SHOWN_KEY = "rtc:first-run-push:shown";

/** dialog.returnValue when the sheet closes because notifications were decided (not snoozed). */
export const FIRST_RUN_DECIDED = "decided";
