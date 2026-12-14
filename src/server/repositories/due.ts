import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ESTIMATE_WINDOW_DAYS } from "@/domain/maintenance/constants/thresholds";
import { addDays } from "@/domain/maintenance/dates";
import type { IsoDate, Reading } from "@/domain/maintenance/types";
import { WINDOW_READINGS_MAX } from "./constants/due";
import type { BaselineValue, VehicleRow } from "./due-types";

interface BaselineRow {
  vehicle_id: string;
  maintenance_type_id: string;
  service_date: string;
  km: number | null;
  expires_on: string | null;
  is_approximate: boolean;
}

interface ReadingRow {
  vehicle_id: string;
  reading_date: string;
  km: number;
}

const toReading = (r: ReadingRow): Reading => ({ date: r.reading_date, km: r.km });

/**
 * Baselines of several vehicles: latest non-voided service per vehicle and type (view
 * latest_service_records, invoker rights so RLS applies). Bounded by vehicles × catalog; `count`
 * guards against a silent row cap.
 */
export async function listBaselinesForVehicles(
  supabase: SupabaseClient,
  vehicleIds: readonly string[],
): Promise<VehicleRow<BaselineValue>[]> {
  const { data, error, count } = await supabase
    .from("latest_service_records")
    .select("vehicle_id, maintenance_type_id, service_date, km, expires_on, is_approximate", { count: "exact" })
    .in("vehicle_id", vehicleIds)
    .returns<BaselineRow[]>();
  if (error || (count ?? 0) > data.length) throw new Error("Could not load latest services");
  return data.map((r) => ({
    vehicleId: r.vehicle_id,
    value: {
      maintenanceTypeId: r.maintenance_type_id,
      date: r.service_date,
      km: r.km,
      expiresOn: r.expires_on,
      isApproximate: r.is_approximate,
    },
  }));
}

const activeReadings = (supabase: SupabaseClient) =>
  supabase.from("odometer_readings").select("vehicle_id, reading_date, km").is("deleted_at", null);

/**
 * Readings of the last 90 days of several vehicles (Spec 001 §4.5), ordered by vehicle and newest
 * first. `truncated` when PostgREST's row cap cut the response (exact count larger than the rows).
 */
export async function listWindowReadingsForVehicles(
  supabase: SupabaseClient,
  vehicleIds: readonly string[],
  today: IsoDate,
): Promise<{ rows: VehicleRow<Reading>[]; truncated: boolean }> {
  const { data, error, count } = await supabase
    .from("odometer_readings")
    .select("vehicle_id, reading_date, km", { count: "exact" })
    .in("vehicle_id", vehicleIds)
    .is("deleted_at", null)
    .gte("reading_date", addDays(today, -ESTIMATE_WINDOW_DAYS))
    .order("vehicle_id", { ascending: true })
    .order("reading_date", { ascending: false })
    .order("km", { ascending: false })
    .returns<ReadingRow[]>();
  if (error) throw new Error("Could not load readings");
  return {
    rows: data.map((r) => ({ vehicleId: r.vehicle_id, value: toReading(r) })),
    truncated: (count ?? 0) > data.length,
  };
}

/** Readings of the last 90 days of one vehicle (bounded): fallback when the batched read was cut. */
export async function listWindowReadings(
  supabase: SupabaseClient,
  vehicleId: string,
  today: IsoDate,
): Promise<Reading[]> {
  const { data, error } = await activeReadings(supabase)
    .eq("vehicle_id", vehicleId)
    .gte("reading_date", addDays(today, -ESTIMATE_WINDOW_DAYS))
    .order("reading_date", { ascending: false })
    .order("km", { ascending: false })
    .limit(WINDOW_READINGS_MAX)
    .returns<ReadingRow[]>();
  if (error) throw new Error("Could not load readings");
  return data.map(toReading);
}

/** Oldest and newest active reading of one vehicle, for the whole-history fallback of the average. */
export async function listHistoryBounds(supabase: SupabaseClient, vehicleId: string): Promise<Reading[]> {
  const [oldest, newest] = await Promise.all([
    activeReadings(supabase)
      .eq("vehicle_id", vehicleId)
      .order("reading_date", { ascending: true })
      .order("km", { ascending: true })
      .limit(1)
      .returns<ReadingRow[]>(),
    activeReadings(supabase)
      .eq("vehicle_id", vehicleId)
      .order("km", { ascending: false })
      .order("reading_date", { ascending: false })
      .limit(1)
      .returns<ReadingRow[]>(),
  ]);
  if (oldest.error || newest.error) throw new Error("Could not load readings");
  return [...oldest.data, ...newest.data].map(toReading);
}
