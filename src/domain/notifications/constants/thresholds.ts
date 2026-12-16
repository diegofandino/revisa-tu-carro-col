// Task 017 §2 (approved Q2). Push thresholds are deliberately separate from the UI "Pronto"
// thresholds in src/domain/maintenance/constants/thresholds.ts (approved Q6): the badge informs,
// the push interrupts.

/** Mechanical rules: `soon` when ≤ 500 km remain… */
export const MECHANICAL_SOON_KM = 500;
/** …or ≤ 15 days remain (whichever comes first). */
export const MECHANICAL_SOON_DAYS = 15;

/** Legal documents (SOAT, RTM): `soon` when ≤ 30 days remain before expiry… */
export const LEGAL_SOON_DAYS = 30;
/** …and `very_soon` when ≤ 7 days remain. */
export const LEGAL_VERY_SOON_DAYS = 7;

/** The km data of a vehicle is stale when its latest reading is more than 30 days old. */
export const STALE_KM_DAYS = 30;

/** Cycle key used when the rule has never been serviced. */
export const NO_CYCLE = "none";
