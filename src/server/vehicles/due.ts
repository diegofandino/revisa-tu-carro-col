import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { IsoDate } from "@/domain/maintenance/types";
import {
  listBaselinesForVehicles,
  listHistoryBounds,
  listWindowReadings,
  listWindowReadingsForVehicles,
} from "@/server/repositories/due";
import { listCurrentRulesForVehicles } from "@/server/repositories/rules";
import { timed } from "@/server/timing/timed";
import { type DueSource, loadDueForVehicles, type VehicleDueView } from "./due-batch";

/** The due view's data access under the caller's session: every query is filtered by RLS. */
function supabaseDueSource(supabase: SupabaseClient, today: IsoDate): DueSource {
  return {
    rules: (ids) => listCurrentRulesForVehicles(supabase, ids),
    baselines: (ids) => listBaselinesForVehicles(supabase, ids),
    windowReadings: (ids) => listWindowReadingsForVehicles(supabase, ids, today),
    vehicleWindowReadings: (id) => listWindowReadings(supabase, id, today),
    historyBounds: (id) => listHistoryBounds(supabase, id),
  };
}

/** Upcoming services of several vehicles, keyed by vehicle id (batched; see loadDueForVehicles). */
export function loadVehiclesDue(
  supabase: SupabaseClient,
  vehicleIds: readonly string[],
  today: IsoDate,
): Promise<Map<string, VehicleDueView>> {
  return timed("due", () => loadDueForVehicles(supabaseDueSource(supabase, today), vehicleIds, today));
}

/** Upcoming services of one vehicle (rules, baselines and readings are read under the caller's RLS). */
export async function loadVehicleDue(
  supabase: SupabaseClient,
  vehicleId: string,
  today: IsoDate,
): Promise<VehicleDueView> {
  const due = (await loadVehiclesDue(supabase, [vehicleId], today)).get(vehicleId);
  if (!due) throw new Error("Could not load upcoming services");
  return due;
}
