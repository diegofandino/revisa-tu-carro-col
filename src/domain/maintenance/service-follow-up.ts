import type { MaintenanceKind } from "./types";

/**
 * What to do after a service is saved (task 015a):
 * - "auto-rule": legal document (SOAT, RTM) with no current rule → create the rule (it needs no interval).
 * - "notice": mechanical type with no current rule → tell the user to configure its interval.
 * - "none": the type already has a current rule.
 */
export type ServiceFollowUp = "auto-rule" | "notice" | "none";

/** A rule of the vehicle as stored; archived rules (archivedAt set) do not count. */
export interface ExistingRule {
  maintenanceTypeId: string;
  archivedAt: string | null;
}

export function serviceFollowUp(
  kind: MaintenanceKind,
  maintenanceTypeId: string,
  rules: readonly ExistingRule[],
): ServiceFollowUp {
  const hasCurrentRule = rules.some((r) => r.maintenanceTypeId === maintenanceTypeId && r.archivedAt === null);
  if (hasCurrentRule) return "none";
  return kind === "legal" ? "auto-rule" : "notice";
}
