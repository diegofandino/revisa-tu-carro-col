import { describe, expect, it } from "bun:test";
import {
  configureRulePath,
  editVehiclePath,
  readingsPath,
  registerServicePath,
  rulesPath,
  servicesPath,
  vehiclePath,
} from "./paths";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TYPE = "11111111-1111-4111-8111-111111111111";

describe("vehicle paths", () => {
  it("build each section path from the vehicle id", () => {
    expect(vehiclePath(ID)).toBe(`/panel/vehiculos/${ID}`);
    expect(editVehiclePath(ID)).toBe(`/panel/vehiculos/${ID}/editar`);
    expect(readingsPath(ID)).toBe(`/panel/vehiculos/${ID}/lecturas`);
    expect(rulesPath(ID)).toBe(`/panel/vehiculos/${ID}/reglas`);
    expect(servicesPath(ID)).toBe(`/panel/vehiculos/${ID}/servicios`);
  });

  it("pre-select a maintenance type with ?tipo=, encoded", () => {
    expect(registerServicePath(ID, TYPE)).toBe(`/panel/vehiculos/${ID}/servicios?tipo=${TYPE}`);
    expect(configureRulePath(ID, TYPE)).toBe(`/panel/vehiculos/${ID}/reglas?tipo=${TYPE}`);
    expect(configureRulePath(ID, "a&b=c")).toBe(`/panel/vehiculos/${ID}/reglas?tipo=a%26b%3Dc`);
  });
});
