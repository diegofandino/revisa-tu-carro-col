import { daysBetween } from "../maintenance/dates";
import type { IsoDate, MaintenanceKind, RuleEvaluation } from "../maintenance/types";
import {
  LEGAL_SOON_DAYS,
  LEGAL_VERY_SOON_DAYS,
  MECHANICAL_SOON_DAYS,
  MECHANICAL_SOON_KM,
  NO_CYCLE,
  STALE_KM_DAYS,
} from "./constants/thresholds";
import type { NotificationKey, RuleStage, StaleKmNotice } from "./types";

interface StageOptions {
  /**
   * The vehicle's km data is stale (see `isKmStale`): the km `soon` check is skipped, date checks stay.
   * Km already past due on the old reading still means `overdue` (odometers only go up; task 017 Q8).
   */
  kmIsStale?: boolean;
}

/**
 * Current stage of a rule for notifications (task 017a). Only the highest stage reached is returned:
 * there is no catch-up of stages that were skipped between runs.
 *
 * Uses only `remainingKm` and `remainingDays`; the km-based date estimate (`estimatedKmDate`) never
 * triggers a stage on its own, and approximate baselines are staged like exact ones. The UI status
 * (`evaluation.status`) is ignored except for `no_baseline`, because it uses different thresholds.
 */
export function stageFor(
  evaluation: RuleEvaluation,
  kind: MaintenanceKind,
  { kmIsStale = false }: StageOptions = {},
): RuleStage | null {
  if (evaluation.status === "no_baseline") return null;
  const days = evaluation.remainingDays;

  if (kind === "legal") {
    if (days === null) return null;
    if (days < 0) return "overdue";
    if (days <= LEGAL_VERY_SOON_DAYS) return "very_soon";
    return days <= LEGAL_SOON_DAYS ? "soon" : null;
  }

  const km = evaluation.remainingKm;
  if ((km !== null && km <= 0) || (days !== null && days < 0)) return "overdue";
  if ((!kmIsStale && km !== null && km <= MECHANICAL_SOON_KM) || (days !== null && days <= MECHANICAL_SOON_DAYS))
    return "soon";
  return null;
}

/**
 * True when the latest reading is more than 30 days before `today` (exactly 30 days is not stale).
 * A vehicle with no readings is not stale: its km checks are already off (no current km) and there
 * is no reading to "update", so asking for one belongs to the app's setup, not to a push.
 * `today` must be the Colombian calendar date (`todayInBogota()`), not a UTC date.
 */
export function isKmStale(latestReadingDate: IsoDate | null, today: IsoDate): boolean {
  if (latestReadingDate === null) return false;
  return daysBetween(latestReadingDate, today) > STALE_KM_DAYS;
}

/** The vehicle's "actualiza tu kilometraje" notice, or null when its km data is fresh or absent. */
export function staleKmNotice(latestReadingDate: IsoDate | null, today: IsoDate): StaleKmNotice | null {
  if (latestReadingDate === null || !isKmStale(latestReadingDate, today)) return null;
  return { stage: "stale_km", cycleKey: latestReadingDate };
}

/** Cycle of a rule: the id of its last service, or "none". Registering a service starts a new cycle. */
export function cycleKey(lastServiceId: string | null): string {
  if (lastServiceId !== null && lastServiceId.trim() === "") throw new RangeError("Empty service id");
  return lastServiceId ?? NO_CYCLE;
}

/** Log key of a rule stage (task 017 Q7: subject = rule id). */
export function ruleNotificationKey(ruleId: string, stage: RuleStage, lastServiceId: string | null): NotificationKey {
  return { subjectId: requireId(ruleId), stage, cycleKey: cycleKey(lastServiceId) };
}

/** Log key of a stale-km notice (task 017 Q7: subject = vehicle id, cycle = latest reading date). */
export function staleKmNotificationKey(vehicleId: string, notice: StaleKmNotice): NotificationKey {
  return { subjectId: requireId(vehicleId), stage: notice.stage, cycleKey: notice.cycleKey };
}

function requireId(id: string): string {
  if (id.trim() === "") throw new RangeError("Empty subject id");
  return id;
}
