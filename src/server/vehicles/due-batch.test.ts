import { describe, expect, it, mock } from "bun:test";
import { ESTIMATE_WINDOW_DAYS } from "@/domain/maintenance/constants/thresholds";
import { addDays } from "@/domain/maintenance/dates";
import type { Baseline, Reading } from "@/domain/maintenance/types";
import { buildVehicleDue } from "@/domain/maintenance/vehicle-due";
import { MAX_PARALLEL_LOADS, VEHICLES_PER_QUERY, WINDOW_READINGS_MAX } from "@/server/repositories/constants/due";
import type { BaselineValue, DueRule, VehicleRow } from "@/server/repositories/due-types";
import {
  chunk,
  completeVehicles,
  type DueSource,
  groupByVehicle,
  loadDueForVehicles,
  mapWithConcurrency,
  needsHistoryBounds,
} from "./due-batch";

const TODAY = "2026-12-14";
const MINE = "account-mine";
const OTHER = "account-other";

// Synthetic vehicles: ids are opaque strings here (the real ones are UUIDs checked by RLS).
const ACTIVE = "a1"; // readings inside the window, rules and baselines
const EMPTY = "b2"; // no rules, no readings
const OLD_ONLY = "c3"; // readings only before the window: needs the whole-history fallback
const FEW = "d4"; // one recent reading plus old ones: window has no average
const FOREIGN = "z9"; // another account's vehicle

const OIL: DueRule = {
  ruleId: "r-oil",
  maintenanceTypeId: "t-oil",
  name: "Cambio de aceite",
  kind: "mechanical",
  rule: { kind: "mechanical", intervalKm: 5000, intervalMonths: 6 },
};
const SOAT: DueRule = {
  ruleId: "r-soat",
  maintenanceTypeId: "t-soat",
  name: "SOAT",
  kind: "legal",
  rule: { kind: "legal", intervalKm: null, intervalMonths: null },
};
const BRAKES: DueRule = {
  ruleId: "r-brakes",
  maintenanceTypeId: "t-brakes",
  name: "Pastillas de freno",
  kind: "mechanical",
  rule: { kind: "mechanical", intervalKm: 20000, intervalMonths: null },
};

interface Db {
  accountOf: Record<string, string>;
  rules: VehicleRow<DueRule>[];
  baselines: VehicleRow<BaselineValue>[];
  readings: VehicleRow<Reading>[];
}

/** Readings every `step` days from `fromDaysAgo` to `toDaysAgo`, km growing 40/day (monotonic). */
function readingsOf(vehicleId: string, fromDaysAgo: number, toDaysAgo: number, step: number, baseKm: number) {
  const rows: VehicleRow<Reading>[] = [];
  for (let d = fromDaysAgo; d >= toDaysAgo; d -= step) {
    rows.push({ vehicleId, value: { date: addDays(TODAY, -d), km: baseKm + (fromDaysAgo - d) * 40 } });
  }
  return rows;
}

function baseline(vehicleId: string, maintenanceTypeId: string, b: Baseline): VehicleRow<BaselineValue> {
  return { vehicleId, value: { maintenanceTypeId, ...b } };
}

function sampleDb(): Db {
  return {
    accountOf: { [ACTIVE]: MINE, [EMPTY]: MINE, [OLD_ONLY]: MINE, [FEW]: MINE, [FOREIGN]: OTHER },
    rules: [
      { vehicleId: ACTIVE, value: OIL },
      { vehicleId: OLD_ONLY, value: OIL },
      { vehicleId: ACTIVE, value: SOAT },
      { vehicleId: FEW, value: BRAKES },
      { vehicleId: FOREIGN, value: OIL },
      { vehicleId: ACTIVE, value: BRAKES },
    ],
    baselines: [
      baseline(ACTIVE, "t-oil", { date: addDays(TODAY, -150), km: 10000, expiresOn: null, isApproximate: false }),
      baseline(ACTIVE, "t-soat", {
        date: addDays(TODAY, -340),
        km: null,
        expiresOn: addDays(TODAY, 20),
        isApproximate: false,
      }),
      baseline(OLD_ONLY, "t-oil", { date: addDays(TODAY, -300), km: 30000, expiresOn: null, isApproximate: true }),
      baseline(FOREIGN, "t-oil", { date: addDays(TODAY, -10), km: 99999, expiresOn: null, isApproximate: false }),
    ],
    readings: [
      ...readingsOf(ACTIVE, 200, 0, 5, 9000),
      ...readingsOf(OLD_ONLY, 300, 120, 30, 30000),
      ...readingsOf(FEW, 400, 200, 50, 50000),
      { vehicleId: FEW, value: { date: addDays(TODAY, -3), km: 70000 } },
      ...readingsOf(FOREIGN, 60, 0, 1, 1),
    ],
  };
}

const byDateDescKmDesc = (a: Reading, b: Reading) => (a.date === b.date ? b.km - a.km : a.date < b.date ? 1 : -1);
const windowStart = addDays(TODAY, -ESTIMATE_WINDOW_DAYS);

/**
 * In-memory DueSource with the semantics of the real queries: RLS (only the caller's account),
 * `in.(…)` filters, ordering, and an optional row cap that reports truncation like `count: exact`.
 */
function fakeSource(db: Db, options: { rowCap?: number } = {}) {
  const visible = <T>(rows: VehicleRow<T>[], ids: readonly string[]) =>
    rows.filter((r) => db.accountOf[r.vehicleId] === MINE && ids.includes(r.vehicleId));
  const inWindow = (r: Reading) => r.date >= windowStart && r.date <= TODAY;

  const source = {
    rules: mock(async (ids: readonly string[]) => visible(db.rules, ids)),
    baselines: mock(async (ids: readonly string[]) => visible(db.baselines, ids)),
    windowReadings: mock(async (ids: readonly string[]) => {
      const all = visible(db.readings, ids)
        .filter((r) => inWindow(r.value))
        .sort((a, b) =>
          a.vehicleId === b.vehicleId ? byDateDescKmDesc(a.value, b.value) : a.vehicleId < b.vehicleId ? -1 : 1,
        );
      const cap = options.rowCap ?? Number.POSITIVE_INFINITY;
      return { rows: all.slice(0, cap), truncated: all.length > cap };
    }),
    vehicleWindowReadings: mock(async (id: string) =>
      visible(db.readings, [id])
        .map((r) => r.value)
        .filter(inWindow)
        .sort(byDateDescKmDesc)
        .slice(0, WINDOW_READINGS_MAX),
    ),
    historyBounds: mock(async (id: string) => {
      const mine = visible(db.readings, [id]).map((r) => r.value);
      const oldest = [...mine].sort((a, b) => (a.date === b.date ? a.km - b.km : a.date < b.date ? -1 : 1))[0];
      const newest = [...mine].sort((a, b) => (a.km === b.km ? (a.date < b.date ? 1 : -1) : b.km - a.km))[0];
      return [oldest, newest].filter((r) => r !== undefined);
    }),
  } satisfies DueSource;
  return source;
}

/** The previous per-vehicle computation (five queries per vehicle), used as the reference. */
async function perVehicleReference(source: ReturnType<typeof fakeSource>, id: string) {
  const rules = (await source.rules([id])).map((r) => r.value);
  const baselines = new Map(
    (await source.baselines([id])).map(({ value: { maintenanceTypeId, ...b } }) => [maintenanceTypeId, b]),
  );
  const readings = [...(await source.vehicleWindowReadings(id)), ...(await source.historyBounds(id))];
  return buildVehicleDue(rules, baselines, readings, TODAY);
}

describe("loadDueForVehicles", () => {
  it("returns an empty map and runs no query for an empty vehicle list", async () => {
    const source = fakeSource(sampleDb());
    expect(await loadDueForVehicles(source, [], TODAY)).toEqual(new Map());
    expect(source.rules).not.toHaveBeenCalled();
    expect(source.baselines).not.toHaveBeenCalled();
    expect(source.windowReadings).not.toHaveBeenCalled();
    expect(source.historyBounds).not.toHaveBeenCalled();
  });

  it("gives the same result as computing each vehicle alone", async () => {
    const source = fakeSource(sampleDb());
    const ids = [ACTIVE, EMPTY, OLD_ONLY, FEW];
    const batched = await loadDueForVehicles(source, ids, TODAY);
    expect([...batched.keys()]).toEqual(ids);
    for (const id of ids) expect(batched.get(id)).toEqual(await perVehicleReference(fakeSource(sampleDb()), id));
    // Sanity: the reference really exercises statuses, estimates and the fallback.
    expect(batched.get(ACTIVE)?.items.map((i) => i.ruleId)).toHaveLength(3);
    expect(batched.get(OLD_ONLY)?.avgKmPerDay).not.toBeNull();
  });

  it("uses one query per table for all vehicles", async () => {
    const source = fakeSource(sampleDb());
    await loadDueForVehicles(source, [ACTIVE, EMPTY, OLD_ONLY, FEW], TODAY);
    expect(source.rules).toHaveBeenCalledTimes(1);
    expect(source.baselines).toHaveBeenCalledTimes(1);
    expect(source.windowReadings).toHaveBeenCalledTimes(1);
    expect(source.vehicleWindowReadings).not.toHaveBeenCalled();
  });

  it("reads the history bounds only for vehicles whose window gives no average", async () => {
    const source = fakeSource(sampleDb());
    await loadDueForVehicles(source, [ACTIVE, EMPTY, OLD_ONLY, FEW], TODAY);
    expect(source.historyBounds.mock.calls.map(([id]) => id).sort()).toEqual([EMPTY, OLD_ONLY, FEW]);
  });

  it("gives vehicles without rules or readings an empty view", async () => {
    const due = (await loadDueForVehicles(fakeSource(sampleDb()), [EMPTY], TODAY)).get(EMPTY);
    expect(due).toEqual({
      currentKm: null,
      avgKmPerDay: null,
      items: [],
      counts: { overdue: 0, due_soon: 0, no_baseline: 0, ok: 0 },
    });
  });

  it("never returns another account's data, even when its id is requested", async () => {
    const result = await loadDueForVehicles(fakeSource(sampleDb()), [ACTIVE, FOREIGN], TODAY);
    // RLS hides the foreign rows: its entry carries nothing of the other account.
    expect(result.get(FOREIGN)).toEqual({
      currentKm: null,
      avgKmPerDay: null,
      items: [],
      counts: { overdue: 0, due_soon: 0, no_baseline: 0, ok: 0 },
    });
  });

  it("drops rows of vehicles that were not requested", async () => {
    const leaky = fakeSource(sampleDb());
    const db = sampleDb();
    // A misbehaving query returning every row (ignoring the ids filter) must not leak into the result.
    leaky.rules.mockImplementation(async () => db.rules);
    leaky.baselines.mockImplementation(async () => db.baselines);
    leaky.windowReadings.mockImplementation(async () => ({ rows: db.readings, truncated: false }));
    const result = await loadDueForVehicles(leaky, [EMPTY], TODAY);
    expect([...result.keys()]).toEqual([EMPTY]);
    expect(result.get(EMPTY)?.items).toEqual([]);
  });

  it("deduplicates requested ids", async () => {
    const source = fakeSource(sampleDb());
    const result = await loadDueForVehicles(source, [ACTIVE, ACTIVE], TODAY);
    expect([...result.keys()]).toEqual([ACTIVE]);
    expect(source.rules.mock.calls[0][0]).toEqual([ACTIVE]);
  });

  it("re-reads only the possibly incomplete vehicles when the batched readings were cut", async () => {
    const db = sampleDb();
    db.readings.push(...readingsOf(EMPTY, 80, 0, 1, 500));
    // a1 has 19 window rows, b2 81: a cap of 25 cuts inside b2, so a1 is complete and b2/d4 are re-read.
    const source = fakeSource(db, { rowCap: 25 });
    const ids = [ACTIVE, EMPTY, FEW];
    const batched = await loadDueForVehicles(source, ids, TODAY);
    expect(source.vehicleWindowReadings.mock.calls.map(([id]) => id).sort()).toEqual([EMPTY, FEW]);
    for (const id of ids) expect(batched.get(id)).toEqual(await perVehicleReference(fakeSource(db), id));
  });

  it("splits many vehicles into chunks of VEHICLES_PER_QUERY", async () => {
    const source = fakeSource(sampleDb());
    const ids = Array.from({ length: VEHICLES_PER_QUERY + 2 }, (_, i) => `v${i}`);
    const result = await loadDueForVehicles(source, ids, TODAY);
    expect(result.size).toBe(ids.length);
    expect(source.rules.mock.calls.map(([part]) => part.length)).toEqual([VEHICLES_PER_QUERY, 2]);
  });

  it("caps a vehicle's window and then also reads its history bounds, like the per-vehicle query", async () => {
    const db = sampleDb();
    // Several readings a day for 90 days: more than WINDOW_READINGS_MAX inside the window.
    for (let d = 89; d >= 0; d -= 1) {
      for (let k = 0; k < 6; k += 1)
        db.readings.push({ vehicleId: EMPTY, value: { date: addDays(TODAY, -d), km: (89 - d) * 100 + k } });
    }
    const source = fakeSource(db);
    const batched = await loadDueForVehicles(source, [EMPTY], TODAY);
    expect(source.historyBounds).toHaveBeenCalledTimes(1);
    expect(batched.get(EMPTY)).toEqual(await perVehicleReference(fakeSource(db), EMPTY));
  });
});

describe("bounded concurrency", () => {
  /** Tracks how many calls are in flight; each call waits a tick so they overlap if allowed to. */
  function tracker() {
    let inFlight = 0;
    let max = 0;
    const run = async <T>(value: T): Promise<T> => {
      inFlight += 1;
      max = Math.max(max, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return value;
    };
    return { run, max: () => max };
  }

  it("reads the history bounds of ~60 vehicles without an average at most MAX_PARALLEL_LOADS at a time", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `n${String(i).padStart(2, "0")}`);
    const t = tracker();
    const source = fakeSource(sampleDb());
    source.historyBounds.mockImplementation(() => t.run<Reading[]>([]));
    const result = await loadDueForVehicles(source, ids, TODAY);
    expect(result.size).toBe(60);
    expect(source.historyBounds).toHaveBeenCalledTimes(60);
    expect(t.max()).toBe(MAX_PARALLEL_LOADS);
    // 60 vehicles = 3 chunks of batched queries, also bounded.
    expect(source.rules).toHaveBeenCalledTimes(Math.ceil(60 / VEHICLES_PER_QUERY));
  });

  it("bounds the batched chunks too", async () => {
    const ids = Array.from({ length: VEHICLES_PER_QUERY * 6 }, (_, i) => `m${i}`);
    const t = tracker();
    const source = fakeSource(sampleDb());
    source.rules.mockImplementation(() => t.run<VehicleRow<DueRule>[]>([]));
    await loadDueForVehicles(source, ids, TODAY);
    expect(source.rules).toHaveBeenCalledTimes(6);
    expect(t.max()).toBe(MAX_PARALLEL_LOADS);
  });

  it("mapWithConcurrency keeps the order of results and handles empty input", async () => {
    const t = tracker();
    expect(await mapWithConcurrency([3, 1, 2], 2, (n) => t.run(n * 10))).toEqual([30, 10, 20]);
    expect(t.max()).toBe(2);
    expect(await mapWithConcurrency([], 4, async (n: number) => n)).toEqual([]);
    // A non-positive limit still makes progress (one at a time).
    expect(await mapWithConcurrency([1, 2], 0, async (n) => n + 1)).toEqual([2, 3]);
  });

  it("propagates a failure", async () => {
    await expect(
      mapWithConcurrency([1, 2], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      }),
    ).rejects.toThrow("boom");
  });
});

describe("helpers", () => {
  it("chunk splits in order and handles empty input", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });

  it("groupByVehicle keeps order and only requested ids", () => {
    const rows = [
      { vehicleId: "x", value: 1 },
      { vehicleId: "y", value: 2 },
      { vehicleId: "x", value: 3 },
    ];
    expect(groupByVehicle(rows, ["x", "z"])).toEqual(
      new Map([
        ["x", [1, 3]],
        ["z", []],
      ]),
    );
  });

  it("completeVehicles excludes the last vehicle seen", () => {
    expect(completeVehicles([])).toEqual(new Set());
    expect(
      completeVehicles([
        { vehicleId: "a", value: 0 },
        { vehicleId: "b", value: 0 },
        { vehicleId: "b", value: 0 },
      ]),
    ).toEqual(new Set(["a"]));
  });

  it("needsHistoryBounds when the window has no average or hit the cap", () => {
    expect(needsHistoryBounds([], TODAY)).toBe(true);
    expect(needsHistoryBounds([{ date: TODAY, km: 10 }], TODAY)).toBe(true);
    expect(
      needsHistoryBounds(
        [
          { date: TODAY, km: 1000 },
          { date: addDays(TODAY, -30), km: 100 },
        ],
        TODAY,
      ),
    ).toBe(false);
    const full = Array.from({ length: WINDOW_READINGS_MAX }, (_, i) => ({ date: addDays(TODAY, -(i % 90)), km: 1 }));
    expect(needsHistoryBounds(full, TODAY)).toBe(true);
  });
});
