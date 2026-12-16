import type { IsoDate } from "../maintenance/types";

/** Stage of a maintenance rule, from least to most urgent. Mechanical rules have no `very_soon`. */
export type RuleStage = "soon" | "very_soon" | "overdue";

/** Every stage that can be logged; `stale_km` is per vehicle, not per rule. */
export type NotificationStage = RuleStage | "stale_km";

/**
 * Idempotency key of one notification (task 017 Q7): `subjectId` is the rule id for rule stages and
 * the vehicle id for `stale_km`; `cycleKey` is the last service id (or "none") for rule stages and
 * the latest reading date for `stale_km`.
 */
export interface NotificationKey {
  subjectId: string;
  stage: NotificationStage;
  cycleKey: string;
}

export interface StaleKmNotice {
  stage: "stale_km";
  /** Date of the latest reading: a new reading starts a new cycle. */
  cycleKey: IsoDate;
}
