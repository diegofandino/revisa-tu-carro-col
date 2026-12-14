import { averageKmPerDay } from "@/domain/maintenance/estimate";
import type { IsoDate, Reading } from "@/domain/maintenance/types";
import { buildVehicleDue, type VehicleDue } from "@/domain/maintenance/vehicle-due";
import { MAX_PARALLEL_LOADS, VEHICLES_PER_QUERY, WINDOW_READINGS_MAX } from "@/server/repositories/constants/due";
import type { BaselineValue, DueRule, VehicleRow } from "@/server/repositories/due-types";

export type VehicleDueView = VehicleDue<DueRule>;

/**
 * Data access for the due view, read under the caller's session (RLS). Batched calls take several
 * vehicle ids and return rows tagged with their vehicle; the per-vehicle calls are fallbacks.
 */
export interface DueSource {
  /** Current rules, oldest first (per vehicle order is preserved by grouping). */
  rules(vehicleIds: readonly string[]): Promise<VehicleRow<DueRule>[]>;
  baselines(vehicleIds: readonly string[]): Promise<VehicleRow<BaselineValue>[]>;
  /**
   * Readings of the last 90 days, ordered by vehicle, newest first. `truncated` when the response
   * holds fewer rows than match (row cap): then the last vehicle in it may be incomplete.
   */
  windowReadings(vehicleIds: readonly string[]): Promise<{ rows: VehicleRow<Reading>[]; truncated: boolean }>;
  /** Readings of the last 90 days of one vehicle, newest first, at most WINDOW_READINGS_MAX. */
  vehicleWindowReadings(vehicleId: string): Promise<Reading[]>;
  /** Oldest and newest active reading of one vehicle (whole-history fallback of the average). */
  historyBounds(vehicleId: string): Promise<Reading[]>;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Like `Promise.all(items.map(fn))` (same order of results) but with at most `limit` calls in flight.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

/**
 * Groups rows by vehicle, keeping their order. Only the requested ids get an entry (an empty list
 * when they have no rows); rows of any other vehicle are dropped, never returned.
 */
export function groupByVehicle<T>(rows: readonly VehicleRow<T>[], vehicleIds: readonly string[]): Map<string, T[]> {
  const groups = new Map<string, T[]>(vehicleIds.map((id) => [id, []]));
  for (const row of rows) groups.get(row.vehicleId)?.push(row.value);
  return groups;
}

/**
 * Vehicles whose window readings are surely complete in a truncated response ordered by vehicle:
 * every vehicle seen before the last one seen. The last one, and any not seen, must be re-read.
 */
export function completeVehicles(rows: readonly VehicleRow<unknown>[]): Set<string> {
  const seen = new Set(rows.map((r) => r.vehicleId));
  const last = rows.at(-1)?.vehicleId;
  if (last !== undefined) seen.delete(last);
  return seen;
}

/**
 * The window readings alone give the same result as window + history bounds when they produce an
 * average and were not capped: the newest reading is in the window (the history is monotonic, I4)
 * and the oldest only matters for the whole-history fallback. Otherwise the bounds are needed.
 */
export function needsHistoryBounds(windowReadings: readonly Reading[], today: IsoDate): boolean {
  return windowReadings.length >= WINDOW_READINGS_MAX || averageKmPerDay([...windowReadings], today) === null;
}

async function loadChunk(source: DueSource, vehicleIds: string[]) {
  const [rules, baselines, window] = await Promise.all([
    source.rules(vehicleIds),
    source.baselines(vehicleIds),
    source.windowReadings(vehicleIds),
  ]);
  const readings = groupByVehicle(window.rows, vehicleIds);
  if (window.truncated) {
    const complete = completeVehicles(window.rows);
    const missing = vehicleIds.filter((id) => !complete.has(id));
    const reread = await mapWithConcurrency(missing, MAX_PARALLEL_LOADS, (id) => source.vehicleWindowReadings(id));
    missing.forEach((id, i) => {
      readings.set(id, reread[i]);
    });
  }
  return { rules: groupByVehicle(rules, vehicleIds), baselines: groupByVehicle(baselines, vehicleIds), readings };
}

/**
 * Upcoming services of several vehicles (task 015b): one query per table for all of them (chunked),
 * instead of five per vehicle, then grouped in memory. Results are the same as computing each
 * vehicle alone. Ids should be vehicles the caller can read; RLS still filters every query, and
 * rows of other vehicles are never returned.
 */
export async function loadDueForVehicles(
  source: DueSource,
  vehicleIds: readonly string[],
  today: IsoDate,
): Promise<Map<string, VehicleDueView>> {
  const ids = [...new Set(vehicleIds)];
  if (ids.length === 0) return new Map();

  const parts = await mapWithConcurrency(chunk(ids, VEHICLES_PER_QUERY), MAX_PARALLEL_LOADS, (part) =>
    loadChunk(source, part),
  );
  const rulesBy = new Map(parts.flatMap((p) => [...p.rules]));
  const baselinesBy = new Map(parts.flatMap((p) => [...p.baselines]));
  const windowBy = new Map(
    parts.flatMap((p) => [...p.readings]).map(([id, r]) => [id, r.slice(0, WINDOW_READINGS_MAX)]),
  );

  const withBounds = ids.filter((id) => needsHistoryBounds(windowBy.get(id) ?? [], today));
  const bounds = await mapWithConcurrency(withBounds, MAX_PARALLEL_LOADS, (id) => source.historyBounds(id));
  const boundsBy = new Map(withBounds.map((id, i) => [id, bounds[i]]));

  return new Map(
    ids.map((id) => {
      const baselines = new Map(
        (baselinesBy.get(id) ?? []).map(({ maintenanceTypeId, ...b }) => [maintenanceTypeId, b]),
      );
      const readings = [...(windowBy.get(id) ?? []), ...(boundsBy.get(id) ?? [])];
      return [id, buildVehicleDue(rulesBy.get(id) ?? [], baselines, readings, today)];
    }),
  );
}
