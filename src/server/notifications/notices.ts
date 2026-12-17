import { averageKmPerDay, currentKm } from "@/domain/maintenance/estimate";
import { evaluateRule } from "@/domain/maintenance/evaluate-rule";
import type { IsoDate, MaintenanceKind, Reading } from "@/domain/maintenance/types";
import {
  isKmStale,
  ruleNotificationKey,
  stageFor,
  staleKmNotice,
  staleKmNotificationKey,
} from "@/domain/notifications/stage";
import type { NotificationKey } from "@/domain/notifications/types";
import type { DueRow } from "./job-db";

/** One notification the job may send now: its log key plus what the message shows. */
export interface Notice extends NotificationKey {
  userId: string;
  vehicleId: string;
  vehicleAlias: string;
  /** Maintenance name; null for `stale_km`. */
  typeName: string | null;
  kind: MaintenanceKind | null;
  /** Days left (legal stages use it in the text); null when unknown. */
  remainingDays: number | null;
}

/** Same key = same log row (subject, stage, cycle). User id included for future shared accounts. */
export function noticeId(n: Pick<Notice, "userId" | "subjectId" | "stage" | "cycleKey">): string {
  return `${n.userId}|${n.subjectId}|${n.stage}|${n.cycleKey}`;
}

/** Subject identity for the retry re-check (one current stage per subject and recipient). */
export function subjectId(n: Pick<Notice, "userId" | "subjectId">): string {
  return `${n.userId}|${n.subjectId}`;
}

/**
 * Current notices of one vehicle × member row (task 017a domain, unchanged): each rule is evaluated
 * exactly as the app does (latest km, 90-day average, Colombian `today`), then staged with the push
 * thresholds; a stale odometer adds one `stale_km` notice and turns off the km `soon` check.
 */
export function noticesFor(row: DueRow, today: IsoDate): Notice[] {
  const readings: Reading[] = row.readings.map((r) => ({ date: r.date, km: r.km }));
  const km = currentKm(readings);
  const avg = averageKmPerDay(readings, today);
  const latestDate = readings.reduce<IsoDate | null>((max, r) => (max === null || r.date > max ? r.date : max), null);
  const kmIsStale = isKmStale(latestDate, today);
  const base = { userId: row.user_id, vehicleId: row.vehicle_id, vehicleAlias: row.vehicle_alias };

  const notices: Notice[] = [];
  for (const rule of row.rules) {
    const evaluation = evaluateRule({
      rule: { kind: rule.kind, intervalKm: rule.interval_km, intervalMonths: rule.interval_months },
      baseline: rule.baseline
        ? {
            date: rule.baseline.service_date,
            km: rule.baseline.km,
            expiresOn: rule.baseline.expires_on,
            isApproximate: rule.baseline.is_approximate,
          }
        : null,
      currentKm: km,
      avgKmPerDay: avg,
      today,
    });
    const stage = stageFor(evaluation, rule.kind, { kmIsStale });
    if (stage === null) continue;
    notices.push({
      ...base,
      ...ruleNotificationKey(rule.rule_id, stage, rule.baseline?.service_id ?? null),
      typeName: rule.type_name,
      kind: rule.kind,
      remainingDays: evaluation.remainingDays,
    });
  }

  const stale = staleKmNotice(latestDate, today);
  if (stale !== null) {
    notices.push({
      ...base,
      ...staleKmNotificationKey(row.vehicle_id, stale),
      typeName: null,
      kind: null,
      remainingDays: null,
    });
  }
  return notices;
}
