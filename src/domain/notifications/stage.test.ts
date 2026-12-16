import { describe, expect, it } from "bun:test";
import { addDays, addMonths } from "../maintenance/dates";
import { evaluateRule } from "../maintenance/evaluate-rule";
import type { Baseline, Rule, RuleEvaluation } from "../maintenance/types";
import { cycleKey, isKmStale, ruleNotificationKey, stageFor, staleKmNotice, staleKmNotificationKey } from "./stage";

const today = "2026-11-17";
const oil: Rule = { kind: "mechanical", intervalKm: 5000, intervalMonths: null };
const oilWithTime: Rule = { kind: "mechanical", intervalKm: 5000, intervalMonths: 12 };
const byTime: Rule = { kind: "mechanical", intervalKm: null, intervalMonths: 6 };
const soat: Rule = { kind: "legal", intervalKm: null, intervalMonths: null };
const kmBaseline: Baseline = { date: "2026-10-01", km: 20000, expiresOn: null, isApproximate: false };

/** Mechanical km-only rule with `remaining` km left (baseline 20 000 + 5 000). */
function withRemainingKm(remaining: number, extra: Partial<Baseline> = {}): RuleEvaluation {
  return evaluateRule({
    rule: oil,
    baseline: { ...kmBaseline, ...extra },
    currentKm: 25000 - remaining,
    avgKmPerDay: null,
    today,
  });
}

/** Mechanical time-only rule due exactly `days` days from today. */
function withRemainingDays(days: number): RuleEvaluation {
  const due = addDays(today, days);
  const baseline: Baseline = { date: addMonths(due, -6), km: null, expiresOn: null, isApproximate: false };
  const r = evaluateRule({ rule: byTime, baseline, currentKm: null, avgKmPerDay: null, today });
  expect(r.remainingDays).toBe(days);
  return r;
}

/** Legal document expiring `days` days from today. */
function legalExpiringIn(days: number, isApproximate = false): RuleEvaluation {
  const expiresOn = addDays(today, days);
  const baseline: Baseline = { date: "2026-01-01", km: null, expiresOn, isApproximate };
  return evaluateRule({ rule: soat, baseline, currentKm: null, avgKmPerDay: null, today });
}

describe("stageFor — mechanical by km", () => {
  it("exactly 500 km left is soon, 501 is nothing", () => {
    expect(stageFor(withRemainingKm(500), "mechanical")).toBe("soon");
    expect(stageFor(withRemainingKm(501), "mechanical")).toBeNull();
  });

  it("1 km left is soon; exactly 0 km left is overdue; passed is overdue", () => {
    expect(stageFor(withRemainingKm(1), "mechanical")).toBe("soon");
    expect(stageFor(withRemainingKm(0), "mechanical")).toBe("overdue");
    expect(stageFor(withRemainingKm(-300), "mechanical")).toBe("overdue");
  });

  it("uses its own thresholds, not the UI 'Pronto' ones (Q6)", () => {
    // 4,000 km left on a 40,000 km interval: the UI says due soon (≤ 10%), the push says nothing.
    const rule: Rule = { kind: "mechanical", intervalKm: 40000, intervalMonths: null };
    const r = evaluateRule({ rule, baseline: kmBaseline, currentKm: 56000, avgKmPerDay: null, today });
    expect(r.status).toBe("due_soon");
    expect(stageFor(r, "mechanical")).toBeNull();
    // 30 days left: UI due soon, push nothing (push needs ≤ 15).
    const d30 = withRemainingDays(30);
    expect(d30.status).toBe("due_soon");
    expect(stageFor(d30, "mechanical")).toBeNull();
  });

  it("null remaining km (no current km) and no date gives nothing", () => {
    const r = evaluateRule({ rule: oil, baseline: kmBaseline, currentKm: null, avgKmPerDay: null, today });
    expect(r.remainingKm).toBeNull();
    expect(stageFor(r, "mechanical")).toBeNull();
  });

  it("null baseline km: only the date counts", () => {
    const baseline: Baseline = {
      date: addMonths(addDays(today, 10), -12),
      km: null,
      expiresOn: null,
      isApproximate: false,
    };
    const r = evaluateRule({ rule: oilWithTime, baseline, currentKm: 30000, avgKmPerDay: null, today });
    expect(r.remainingKm).toBeNull();
    expect(stageFor(r, "mechanical")).toBe("soon");
  });

  it("approximate baselines are staged like exact ones", () => {
    const r = withRemainingKm(200, { isApproximate: true });
    expect(r.isApproximate).toBe(true);
    expect(stageFor(r, "mechanical")).toBe("soon");
    expect(stageFor(withRemainingKm(-1, { isApproximate: true }), "mechanical")).toBe("overdue");
  });

  it("an estimate-only km date never triggers a stage on its own", () => {
    // 1,000 km left at 200 km/day → estimated in 5 days, but neither km (≤ 500) nor date (≤ 15) applies.
    const r = evaluateRule({ rule: oil, baseline: kmBaseline, currentKm: 24000, avgKmPerDay: 200, today });
    expect(r.isEstimate).toBe(true);
    expect(r.estimatedKmDate).toBe(addDays(today, 5));
    expect(stageFor(r, "mechanical")).toBeNull();
  });
});

describe("stageFor — mechanical by date", () => {
  it("16 days is nothing, exactly 15 is soon, 0 (due today) is soon", () => {
    expect(stageFor(withRemainingDays(16), "mechanical")).toBeNull();
    expect(stageFor(withRemainingDays(15), "mechanical")).toBe("soon");
    expect(stageFor(withRemainingDays(0), "mechanical")).toBe("soon");
  });

  it("−1 day is overdue", () => {
    expect(stageFor(withRemainingDays(-1), "mechanical")).toBe("overdue");
  });

  it("mechanical rules never produce very_soon", () => {
    for (const d of [0, 3, 7, 10]) expect(stageFor(withRemainingDays(d), "mechanical")).toBe("soon");
  });

  it("whichever comes first: date overdue wins over plenty of km", () => {
    const baseline: Baseline = { ...kmBaseline, date: addMonths(addDays(today, -1), -12) };
    const r = evaluateRule({ rule: oilWithTime, baseline, currentKm: 21000, avgKmPerDay: null, today });
    expect(r.remainingKm).toBe(4000);
    expect(stageFor(r, "mechanical")).toBe("overdue");
  });

  it("whichever comes first: km overdue wins over a far date", () => {
    const baseline: Baseline = { ...kmBaseline, date: "2026-10-01" };
    const r = evaluateRule({ rule: oilWithTime, baseline, currentKm: 25100, avgKmPerDay: null, today });
    expect(r.remainingDays).toBeGreaterThan(15);
    expect(stageFor(r, "mechanical")).toBe("overdue");
  });
});

describe("stageFor — legal (SOAT / RTM)", () => {
  it("31 days nothing, 30 soon, 8 soon, 7 very_soon, 0 very_soon, −1 overdue", () => {
    expect(stageFor(legalExpiringIn(31), "legal")).toBeNull();
    expect(stageFor(legalExpiringIn(30), "legal")).toBe("soon");
    expect(stageFor(legalExpiringIn(8), "legal")).toBe("soon");
    expect(stageFor(legalExpiringIn(7), "legal")).toBe("very_soon");
    expect(stageFor(legalExpiringIn(0), "legal")).toBe("very_soon");
    expect(stageFor(legalExpiringIn(-1), "legal")).toBe("overdue");
  });

  it("approximate legal baselines are staged like exact ones", () => {
    expect(stageFor(legalExpiringIn(5, true), "legal")).toBe("very_soon");
  });

  it("ignores km and stale km entirely", () => {
    const r: RuleEvaluation = { ...legalExpiringIn(60), remainingKm: -100 };
    expect(stageFor(r, "legal")).toBeNull();
    expect(stageFor(legalExpiringIn(-1), "legal", { kmIsStale: true })).toBe("overdue");
  });

  it("a legal evaluation without remaining days gives nothing", () => {
    const r: RuleEvaluation = { ...legalExpiringIn(5), remainingDays: null };
    expect(stageFor(r, "legal")).toBeNull();
  });

  it("a legal document without expiry date is no_baseline → null", () => {
    const baseline: Baseline = { date: "2026-01-01", km: null, expiresOn: null, isApproximate: false };
    const r = evaluateRule({ rule: soat, baseline, currentKm: null, avgKmPerDay: null, today });
    expect(r.status).toBe("no_baseline");
    expect(stageFor(r, "legal")).toBeNull();
  });
});

describe("stageFor — no baseline", () => {
  it("no_baseline gives null for both kinds", () => {
    const mech = evaluateRule({ rule: oil, baseline: null, currentKm: 20000, avgKmPerDay: 30, today });
    const legal = evaluateRule({ rule: soat, baseline: null, currentKm: null, avgKmPerDay: null, today });
    expect(stageFor(mech, "mechanical")).toBeNull();
    expect(stageFor(legal, "legal")).toBeNull();
  });
});

describe("stageFor — only the highest stage (no catch-up)", () => {
  it("returns overdue alone when km is overdue and the date is soon", () => {
    const baseline: Baseline = { ...kmBaseline, date: addMonths(addDays(today, 10), -12) };
    const r = evaluateRule({ rule: oilWithTime, baseline, currentKm: 25500, avgKmPerDay: null, today });
    expect(stageFor(r, "mechanical")).toBe("overdue");
  });

  it("returns overdue for a legal document that jumped past soon and very_soon", () => {
    expect(stageFor(legalExpiringIn(-40), "legal")).toBe("overdue");
  });
});

describe("stageFor — stale km", () => {
  it("skips the km soon check but keeps km overdue (Q8: odometers only go up)", () => {
    expect(stageFor(withRemainingKm(-100), "mechanical", { kmIsStale: true })).toBe("overdue");
    expect(stageFor(withRemainingKm(0), "mechanical", { kmIsStale: true })).toBe("overdue");
    expect(stageFor(withRemainingKm(1), "mechanical", { kmIsStale: true })).toBeNull();
    expect(stageFor(withRemainingKm(100), "mechanical", { kmIsStale: true })).toBeNull();
  });

  it("keeps date checks", () => {
    const baseline: Baseline = { ...kmBaseline, date: addMonths(addDays(today, -1), -12) };
    const r = evaluateRule({ rule: oilWithTime, baseline, currentKm: 26000, avgKmPerDay: null, today });
    expect(stageFor(r, "mechanical", { kmIsStale: true })).toBe("overdue");
    expect(stageFor(withRemainingDays(15), "mechanical", { kmIsStale: true })).toBe("soon");
  });

  it("km overdue with a soon date stays overdue when km is stale (Q8)", () => {
    const baseline: Baseline = { ...kmBaseline, date: addMonths(addDays(today, 10), -12) };
    const r = evaluateRule({ rule: oilWithTime, baseline, currentKm: 25500, avgKmPerDay: null, today });
    expect(stageFor(r, "mechanical", { kmIsStale: true })).toBe("overdue");
  });

  it("kmIsStale: false behaves like the default", () => {
    expect(stageFor(withRemainingKm(0), "mechanical", { kmIsStale: false })).toBe("overdue");
  });
});

describe("isKmStale / staleKmNotice", () => {
  it("exactly 30 days old is fresh, 31 is stale", () => {
    expect(isKmStale(addDays(today, -30), today)).toBe(false);
    expect(isKmStale(addDays(today, -31), today)).toBe(true);
    expect(staleKmNotice(addDays(today, -30), today)).toBeNull();
    expect(staleKmNotice(addDays(today, -31), today)).toEqual({ stage: "stale_km", cycleKey: "2026-10-17" });
  });

  it("a reading today (or a future-dated one) is fresh", () => {
    expect(isKmStale(today, today)).toBe(false);
    expect(isKmStale(addDays(today, 2), today)).toBe(false);
  });

  it("a vehicle with no readings is not stale and gets no notice", () => {
    expect(isKmStale(null, today)).toBe(false);
    expect(staleKmNotice(null, today)).toBeNull();
  });

  it("a new reading starts a new cycle", () => {
    const first = staleKmNotice("2026-09-01", today);
    const later = staleKmNotice("2026-10-01", "2026-12-01");
    expect(first?.cycleKey).toBe("2026-09-01");
    expect(later?.cycleKey).toBe("2026-10-01");
  });

  it("rejects invalid dates", () => {
    expect(() => isKmStale("2026-02-30", today)).toThrow(RangeError);
  });
});

describe("cycleKey and notification keys (Q7)", () => {
  const ruleId = "00000000-0000-4000-8000-000000000001";
  const serviceId = "00000000-0000-4000-8000-000000000002";
  const vehicleId = "00000000-0000-4000-8000-000000000003";

  it("cycleKey is the last service id, or 'none'", () => {
    expect(cycleKey(serviceId)).toBe(serviceId);
    expect(cycleKey(null)).toBe("none");
  });

  it("rejects an empty service id instead of producing an ambiguous key", () => {
    expect(() => cycleKey("")).toThrow(RangeError);
    expect(() => cycleKey("  ")).toThrow(RangeError);
  });

  it("rule keys use the rule id as subject", () => {
    expect(ruleNotificationKey(ruleId, "soon", null)).toEqual({ subjectId: ruleId, stage: "soon", cycleKey: "none" });
    expect(ruleNotificationKey(ruleId, "overdue", serviceId)).toEqual({
      subjectId: ruleId,
      stage: "overdue",
      cycleKey: serviceId,
    });
  });

  it("stale-km keys use the vehicle id as subject and the reading date as cycle", () => {
    const notice = staleKmNotice("2026-09-01", today);
    if (!notice) throw new Error("expected a notice");
    expect(staleKmNotificationKey(vehicleId, notice)).toEqual({
      subjectId: vehicleId,
      stage: "stale_km",
      cycleKey: "2026-09-01",
    });
  });

  it("rejects empty subject ids", () => {
    expect(() => ruleNotificationKey("", "soon", null)).toThrow(RangeError);
    expect(() => staleKmNotificationKey("", { stage: "stale_km", cycleKey: "2026-09-01" })).toThrow(RangeError);
    expect(() => ruleNotificationKey(" ", "soon", null)).toThrow(RangeError);
  });
});

describe("stageFor stays aligned with evaluateRule on overdue", () => {
  it("mechanical stage is overdue exactly when the app status is overdue", () => {
    for (const remaining of [-1000, -1, 0, 1, 499, 500, 501, 4000]) {
      for (const days of [-30, -1, 0, 1, 15, 16, 200]) {
        const due = addDays(today, days);
        const baseline: Baseline = { date: addMonths(due, -12), km: 20000, expiresOn: null, isApproximate: false };
        const r = evaluateRule({ rule: oilWithTime, baseline, currentKm: 25000 - remaining, avgKmPerDay: null, today });
        expect(stageFor(r, "mechanical") === "overdue").toBe(r.status === "overdue");
      }
    }
  });
});
