import type { DueRow, DueRuleRow } from "../job-db";

// Synthetic ids and data only (no real users, plates or endpoints).
export const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const VEHICLE_1 = "11111111-1111-4111-8111-111111111111";
export const VEHICLE_2 = "22222222-2222-4222-8222-222222222222";
export const RULE_OIL = "33333333-3333-4333-8333-333333333333";
export const RULE_SOAT = "44444444-4444-4444-8444-444444444444";
export const RULE_TIRES = "55555555-5555-4555-8555-555555555555";
export const SERVICE_1 = "66666666-6666-4666-8666-666666666666";
export const SERVICE_2 = "77777777-7777-4777-8777-777777777777";
export const SERVICE_3 = "88888888-8888-4888-8888-888888888888";

/** 09:00 in Bogotá (14:00 UTC) on 2026-12-17. */
export const NOW = new Date("2026-12-17T14:00:00Z");
export const TODAY = "2026-12-17";

/** Mechanical rule: due at 15 000 km (baseline 10 000 + 5 000). */
export function oilRule(overrides: Partial<DueRuleRow> = {}): DueRuleRow {
  return {
    rule_id: RULE_OIL,
    type_name: "Cambio de aceite",
    kind: "mechanical",
    interval_km: 5000,
    interval_months: null,
    baseline: {
      service_id: SERVICE_1,
      service_date: "2026-06-01",
      km: 10_000,
      expires_on: null,
      is_approximate: false,
    },
    ...overrides,
  };
}

/** Legal rule expiring on `expiresOn`. */
export function soatRule(expiresOn: string, overrides: Partial<DueRuleRow> = {}): DueRuleRow {
  return {
    rule_id: RULE_SOAT,
    type_name: "SOAT",
    kind: "legal",
    interval_km: null,
    interval_months: null,
    baseline: {
      service_id: SERVICE_2,
      service_date: "2025-12-24",
      km: null,
      expires_on: expiresOn,
      is_approximate: false,
    },
    ...overrides,
  };
}

export function dueRow(overrides: Partial<DueRow> = {}): DueRow {
  return {
    user_id: USER_A,
    vehicle_id: VEHICLE_1,
    vehicle_alias: "Carro de prueba",
    rules: [],
    readings: [{ date: "2026-12-10", km: 14_800 }],
    ...overrides,
  };
}
