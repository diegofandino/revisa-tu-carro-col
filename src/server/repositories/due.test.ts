import { describe, expect, it, mock } from "bun:test";
import { callsOf, fakeSupabase } from "@/server/testing/fake-supabase";
import { WINDOW_READINGS_MAX } from "./constants/due";

mock.module("server-only", () => ({}));
const { listBaselinesForVehicles, listHistoryBounds, listWindowReadings, listWindowReadingsForVehicles } = await import(
  "./due"
);

const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
const TODAY = "2026-12-14";
const WINDOW_START = "2026-09-15";

const baselineRow = (vehicle_id: string) => ({
  vehicle_id,
  maintenance_type_id: "t-oil",
  service_date: "2026-10-01",
  km: 12000,
  expires_on: null,
  is_approximate: true,
});

describe("listBaselinesForVehicles", () => {
  it("filters by the vehicle ids and tags each row with its vehicle", async () => {
    const { client, queries } = fakeSupabase({
      latest_service_records: [{ data: [baselineRow(V1), baselineRow(V2)], error: null, count: 2 }],
    });
    const rows = await listBaselinesForVehicles(client, [V1, V2]);
    expect(callsOf(queries[0], "in")).toEqual([["vehicle_id", [V1, V2]]]);
    expect(callsOf(queries[0], "select")[0][1]).toEqual({ count: "exact" });
    expect(rows).toEqual([
      {
        vehicleId: V1,
        value: { maintenanceTypeId: "t-oil", date: "2026-10-01", km: 12000, expiresOn: null, isApproximate: true },
      },
      {
        vehicleId: V2,
        value: { maintenanceTypeId: "t-oil", date: "2026-10-01", km: 12000, expiresOn: null, isApproximate: true },
      },
    ]);
  });

  it("throws when the response was cut by the row cap", async () => {
    const { client } = fakeSupabase({
      latest_service_records: [{ data: [baselineRow(V1)], error: null, count: 2 }],
    });
    await expect(listBaselinesForVehicles(client, [V1])).rejects.toThrow("Could not load latest services");
  });

  it("throws on a query error", async () => {
    const { client } = fakeSupabase({ latest_service_records: [{ data: null, error: { code: "x" }, count: null }] });
    await expect(listBaselinesForVehicles(client, [V1])).rejects.toThrow("Could not load latest services");
  });
});

describe("listWindowReadingsForVehicles", () => {
  const rows = [
    { vehicle_id: V1, reading_date: "2026-12-10", km: 5000 },
    { vehicle_id: V2, reading_date: "2026-12-01", km: 900 },
  ];

  it("reads the 90-day window of the given vehicles, ordered by vehicle then newest", async () => {
    const { client, queries } = fakeSupabase({ odometer_readings: [{ data: rows, error: null, count: 2 }] });
    const result = await listWindowReadingsForVehicles(client, [V1, V2], TODAY);
    expect(result).toEqual({
      rows: [
        { vehicleId: V1, value: { date: "2026-12-10", km: 5000 } },
        { vehicleId: V2, value: { date: "2026-12-01", km: 900 } },
      ],
      truncated: false,
    });
    const q = queries[0];
    expect(callsOf(q, "in")).toEqual([["vehicle_id", [V1, V2]]]);
    expect(callsOf(q, "is")).toEqual([["deleted_at", null]]);
    expect(callsOf(q, "gte")).toEqual([["reading_date", WINDOW_START]]);
    expect(callsOf(q, "order").map(([column]) => column)).toEqual(["vehicle_id", "reading_date", "km"]);
  });

  it("reports truncation when the exact count exceeds the rows returned", async () => {
    const { client } = fakeSupabase({ odometer_readings: [{ data: rows, error: null, count: 1500 }] });
    expect((await listWindowReadingsForVehicles(client, [V1, V2], TODAY)).truncated).toBe(true);
  });

  it("throws on a query error", async () => {
    const { client } = fakeSupabase({ odometer_readings: [{ data: null, error: { code: "x" }, count: null }] });
    await expect(listWindowReadingsForVehicles(client, [V1], TODAY)).rejects.toThrow("Could not load readings");
  });
});

describe("listWindowReadings (per-vehicle fallback)", () => {
  it("reads one vehicle's window, newest first, capped", async () => {
    const { client, queries } = fakeSupabase({
      odometer_readings: [{ data: [{ vehicle_id: V1, reading_date: "2026-12-10", km: 5000 }], error: null }],
    });
    expect(await listWindowReadings(client, V1, TODAY)).toEqual([{ date: "2026-12-10", km: 5000 }]);
    expect(callsOf(queries[0], "eq")).toEqual([["vehicle_id", V1]]);
    expect(callsOf(queries[0], "limit")).toEqual([[WINDOW_READINGS_MAX]]);
  });

  it("throws on a query error", async () => {
    const { client } = fakeSupabase({ odometer_readings: [{ data: null, error: { code: "x" } }] });
    await expect(listWindowReadings(client, V1, TODAY)).rejects.toThrow("Could not load readings");
  });
});

describe("listHistoryBounds", () => {
  it("returns the oldest and the newest active reading of one vehicle", async () => {
    const { client, queries } = fakeSupabase({
      odometer_readings: [
        { data: [{ vehicle_id: V1, reading_date: "2025-01-01", km: 100 }], error: null },
        { data: [{ vehicle_id: V1, reading_date: "2026-12-10", km: 5000 }], error: null },
      ],
    });
    expect(await listHistoryBounds(client, V1)).toEqual([
      { date: "2025-01-01", km: 100 },
      { date: "2026-12-10", km: 5000 },
    ]);
    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(callsOf(q, "eq")).toEqual([["vehicle_id", V1]]);
      expect(callsOf(q, "limit")).toEqual([[1]]);
    }
  });

  it("is empty for a vehicle without readings", async () => {
    const { client } = fakeSupabase();
    expect(await listHistoryBounds(client, V1)).toEqual([]);
  });

  it("throws when either query fails", async () => {
    const { client } = fakeSupabase({
      odometer_readings: [
        { data: [], error: null },
        { data: null, error: { code: "x" } },
      ],
    });
    await expect(listHistoryBounds(client, V1)).rejects.toThrow("Could not load readings");
  });
});
