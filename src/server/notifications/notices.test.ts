import { describe, expect, it } from "bun:test";
import { noticeId, noticesFor, subjectId } from "./notices";
import {
  dueRow,
  oilRule,
  RULE_OIL,
  RULE_SOAT,
  SERVICE_1,
  soatRule,
  TODAY,
  USER_A,
  VEHICLE_1,
} from "./testing/fixtures";

describe("noticesFor", () => {
  it("stages a mechanical rule from the latest km (200 km left → soon, cycle = last service)", () => {
    expect(noticesFor(dueRow({ rules: [oilRule()] }), TODAY)).toEqual([
      {
        userId: USER_A,
        vehicleId: VEHICLE_1,
        vehicleAlias: "Carro de prueba",
        subjectId: RULE_OIL,
        stage: "soon",
        cycleKey: SERVICE_1,
        typeName: "Cambio de aceite",
        kind: "mechanical",
        remainingDays: null,
      },
    ]);
  });

  it("returns nothing for a rule far from due, or without a baseline", () => {
    const row = dueRow({
      rules: [oilRule({ interval_km: 20_000 }), oilRule({ rule_id: RULE_SOAT, baseline: null })],
    });
    expect(noticesFor(row, TODAY)).toEqual([]);
  });

  it("marks km past due as overdue", () => {
    const row = dueRow({ rules: [oilRule()], readings: [{ date: "2026-12-15", km: 15_000 }] });
    expect(noticesFor(row, TODAY).map((n) => n.stage)).toEqual(["overdue"]);
  });

  it("stages legal documents by expiry and keeps the days left for the text", () => {
    const verySoon = noticesFor(dueRow({ rules: [soatRule("2026-12-24")] }), TODAY);
    expect(verySoon.map((n) => [n.stage, n.remainingDays])).toEqual([["very_soon", 7]]);
    const soon = noticesFor(dueRow({ rules: [soatRule("2027-01-16")] }), TODAY);
    expect(soon.map((n) => [n.stage, n.remainingDays])).toEqual([["soon", 30]]);
    const expired = noticesFor(dueRow({ rules: [soatRule("2026-12-16")] }), TODAY);
    expect(expired.map((n) => n.stage)).toEqual(["overdue"]);
  });

  it("adds one stale_km notice (cycle = latest reading date) and skips the km soon check", () => {
    const row = dueRow({ rules: [oilRule()], readings: [{ date: "2026-11-01", km: 14_800 }] });
    expect(noticesFor(row, TODAY).map((n) => [n.subjectId, n.stage, n.cycleKey, n.typeName])).toEqual([
      [VEHICLE_1, "stale_km", "2026-11-01", null],
    ]);
  });

  it("uses the newest reading even if the rows arrive unordered", () => {
    const row = dueRow({
      readings: [
        { date: "2026-10-01", km: 13_000 },
        { date: "2026-12-10", km: 14_800 },
        { date: "2026-11-01", km: 14_000 },
      ],
      rules: [oilRule()],
    });
    expect(noticesFor(row, TODAY).map((n) => n.stage)).toEqual(["soon"]);
  });

  it("a vehicle with no readings is not stale and its km checks are off", () => {
    expect(noticesFor(dueRow({ rules: [oilRule()], readings: [] }), TODAY)).toEqual([]);
  });

  it("a never-serviced rule (no baseline) produces no notice", () => {
    // No baseline → no stage at all (017a): nothing to remind about yet.
    expect(noticesFor(dueRow({ rules: [oilRule({ baseline: null })] }), TODAY)).toEqual([]);
  });
});

describe("keys", () => {
  it("noticeId includes user, subject, stage and cycle; subjectId only user and subject", () => {
    const n = { userId: "u", subjectId: "s", stage: "soon" as const, cycleKey: "c" };
    expect(noticeId(n)).toBe("u|s|soon|c");
    expect(subjectId(n)).toBe("u|s");
  });
});
