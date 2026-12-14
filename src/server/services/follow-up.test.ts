import { describe, expect, it, mock } from "bun:test";
import type { ExistingRule } from "@/domain/maintenance/service-follow-up";
import {
  AUTO_RULE_CREATED,
  AUTO_RULE_FAILED,
  afterServiceSaved,
  CONFIGURE_LINK_LABEL,
  NO_INTERVAL_NOTICE,
} from "./follow-up";

const VEHICLE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RTM = { id: "11111111-1111-4111-8111-111111111111", name: "Revisión técnico-mecánica", kind: "legal" as const };
const OIL = { id: "22222222-2222-4222-8222-222222222222", name: "Cambio de aceite", kind: "mechanical" as const };
const linkTo = (typeId: string) => ({
  href: `/panel/vehiculos/${VEHICLE}/reglas?tipo=${typeId}`,
  label: CONFIGURE_LINK_LABEL,
});

function run(
  type: typeof RTM | typeof OIL,
  rules: ExistingRule[] | null,
  createLegalRule: () => Promise<{ ok: true } | { ok: false; error: { code?: string } }> = async () => ({ ok: true }),
) {
  const refresh = mock(() => {});
  const create = mock(createLegalRule);
  return {
    refresh,
    create,
    result: afterServiceSaved({ vehicleId: VEHICLE, type, rules, refresh, createLegalRule: create }),
  };
}

describe("afterServiceSaved", () => {
  it("legal type without a rule: creates it and says it is now tracked", async () => {
    const { refresh, create, result } = run(RTM, []);
    expect(await result).toEqual({
      status: "success",
      message: `Servicio registrado: ${RTM.name}. ${AUTO_RULE_CREATED}`,
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("legal type: a duplicate (23505, concurrent request) still counts as tracked", async () => {
    const { result } = run(RTM, [], async () => ({ ok: false, error: { code: "23505" } }));
    expect(await result).toEqual({
      status: "success",
      message: `Servicio registrado: ${RTM.name}. ${AUTO_RULE_CREATED}`,
    });
  });

  it("legal type: another database error keeps the service, reports it with the configure link and still refreshes", async () => {
    const { refresh, result } = run(RTM, [], async () => ({ ok: false, error: { code: "P0001" } }));
    expect(await result).toEqual({
      status: "success",
      message: `Servicio registrado: ${RTM.name}. ${AUTO_RULE_FAILED}`,
      link: linkTo(RTM.id),
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("legal type: a thrown error is reported the same way, never rethrown", async () => {
    const { refresh, result } = run(RTM, [], async () => {
      throw new Error("network down");
    });
    expect(await result).toEqual({
      status: "success",
      message: `Servicio registrado: ${RTM.name}. ${AUTO_RULE_FAILED}`,
      link: linkTo(RTM.id),
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes before trying the follow-up", async () => {
    const order: string[] = [];
    await afterServiceSaved({
      vehicleId: VEHICLE,
      type: RTM,
      rules: [],
      refresh: () => order.push("refresh"),
      createLegalRule: async () => {
        order.push("create");
        return { ok: true };
      },
    });
    expect(order).toEqual(["refresh", "create"]);
  });

  it("mechanical type without a rule: notice with a link to Mantenimientos, nothing created", async () => {
    const { create, result } = run(OIL, []);
    expect(await result).toEqual({
      status: "success",
      message: `Servicio registrado: ${OIL.name}. ${NO_INTERVAL_NOTICE}`,
      link: linkTo(OIL.id),
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("type with a current rule: plain message, nothing created", async () => {
    const { create, result } = run(RTM, [{ maintenanceTypeId: RTM.id, archivedAt: null }]);
    expect(await result).toEqual({ status: "success", message: `Servicio registrado: ${RTM.name}.` });
    expect(create).not.toHaveBeenCalled();
  });

  it("rules could not be read: the service is reported saved, no follow-up and nothing created", async () => {
    for (const type of [RTM, OIL]) {
      const { refresh, create, result } = run(type, null);
      expect(await result).toEqual({ status: "success", message: `Servicio registrado: ${type.name}.` });
      expect(create).not.toHaveBeenCalled();
      expect(refresh).toHaveBeenCalledTimes(1);
    }
  });
});
