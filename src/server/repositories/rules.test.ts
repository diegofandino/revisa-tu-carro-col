import { describe, expect, it, mock } from "bun:test";
import { callsOf, fakeSupabase } from "@/server/testing/fake-supabase";

mock.module("server-only", () => ({}));
const { listCurrentRulesForVehicles } = await import("./rules");

const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";

const ruleRow = (id: string, vehicle_id: string) => ({
  id,
  vehicle_id,
  interval_km: 5000,
  interval_months: null,
  maintenance_types: { id: "t-oil", code: "oil_change", name_es: "Cambio de aceite", kind: "mechanical" },
});

describe("listCurrentRulesForVehicles", () => {
  it("reads current rules of the given vehicles, oldest first, tagged with their vehicle", async () => {
    const { client, queries } = fakeSupabase({
      maintenance_rules: [{ data: [ruleRow("r1", V1), ruleRow("r2", V2)], error: null, count: 2 }],
    });
    const rows = await listCurrentRulesForVehicles(client, [V1, V2]);
    const q = queries[0];
    expect(callsOf(q, "in")).toEqual([["vehicle_id", [V1, V2]]]);
    expect(callsOf(q, "is")).toEqual([["archived_at", null]]);
    expect(callsOf(q, "order")).toEqual([["created_at", { ascending: true }]]);
    expect(rows).toEqual([
      {
        vehicleId: V1,
        value: {
          ruleId: "r1",
          maintenanceTypeId: "t-oil",
          name: "Cambio de aceite",
          kind: "mechanical",
          rule: { kind: "mechanical", intervalKm: 5000, intervalMonths: null },
        },
      },
      {
        vehicleId: V2,
        value: {
          ruleId: "r2",
          maintenanceTypeId: "t-oil",
          name: "Cambio de aceite",
          kind: "mechanical",
          rule: { kind: "mechanical", intervalKm: 5000, intervalMonths: null },
        },
      },
    ]);
  });

  it("throws when the response was cut by the row cap", async () => {
    const { client } = fakeSupabase({ maintenance_rules: [{ data: [ruleRow("r1", V1)], error: null, count: 3 }] });
    await expect(listCurrentRulesForVehicles(client, [V1])).rejects.toThrow("Could not load rules");
  });

  it("throws on a query error", async () => {
    const { client } = fakeSupabase({ maintenance_rules: [{ data: null, error: { code: "x" }, count: null }] });
    await expect(listCurrentRulesForVehicles(client, [V1])).rejects.toThrow("Could not load rules");
  });
});
