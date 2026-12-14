import { describe, expect, it } from "bun:test";
import { type ExistingRule, serviceFollowUp } from "./service-follow-up";

const RTM = "11111111-1111-4111-8111-111111111111";
const OIL = "22222222-2222-4222-8222-222222222222";
const current = (maintenanceTypeId: string): ExistingRule => ({ maintenanceTypeId, archivedAt: null });
const archived = (maintenanceTypeId: string): ExistingRule => ({
  maintenanceTypeId,
  archivedAt: "2026-12-01T10:00:00Z",
});

describe("serviceFollowUp", () => {
  it("legal type without a rule → auto-rule", () => {
    expect(serviceFollowUp("legal", RTM, [])).toBe("auto-rule");
  });

  it("legal type with a current rule → none", () => {
    expect(serviceFollowUp("legal", RTM, [current(RTM)])).toBe("none");
  });

  it("mechanical type without a rule → notice", () => {
    expect(serviceFollowUp("mechanical", OIL, [])).toBe("notice");
  });

  it("mechanical type with a current rule → none", () => {
    expect(serviceFollowUp("mechanical", OIL, [current(OIL)])).toBe("none");
  });

  it("an archived rule counts as no rule", () => {
    expect(serviceFollowUp("legal", RTM, [archived(RTM)])).toBe("auto-rule");
    expect(serviceFollowUp("mechanical", OIL, [archived(OIL)])).toBe("notice");
  });

  it("a current rule of another type does not count", () => {
    expect(serviceFollowUp("legal", RTM, [current(OIL)])).toBe("auto-rule");
    expect(serviceFollowUp("mechanical", OIL, [current(RTM)])).toBe("notice");
  });

  it("a current rule wins over archived ones of the same type", () => {
    expect(serviceFollowUp("mechanical", OIL, [archived(OIL), current(OIL)])).toBe("none");
  });
});
