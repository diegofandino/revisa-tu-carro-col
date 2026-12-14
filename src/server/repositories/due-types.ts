import type { Baseline, MaintenanceKind } from "@/domain/maintenance/types";

/** A current rule as the due view needs it (task 015b). */
export interface DueRule {
  ruleId: string;
  maintenanceTypeId: string;
  name: string;
  kind: MaintenanceKind;
  rule: { kind: MaintenanceKind; intervalKm: number | null; intervalMonths: number | null };
}

/** A row of a batched query, tagged with the vehicle it belongs to. */
export interface VehicleRow<T> {
  vehicleId: string;
  value: T;
}

/** A baseline row: latest non-voided service of one type for one vehicle. */
export type BaselineValue = Baseline & { maintenanceTypeId: string };
