import type { Page } from "@playwright/test";

type VehicleTab = "Resumen" | "Lecturas" | "Mantenimientos" | "Servicios";

export async function addVehicle(
  page: Page,
  v: { class?: "Carro" | "Moto"; alias: string; km: string; plate?: string },
) {
  await page.goto("/panel/vehiculos/nuevo");
  await page.getByRole("radio", { name: v.class ?? "Carro" }).check();
  await page.getByLabel("Nombre").fill(v.alias);
  await page.getByLabel("Kilometraje actual").fill(v.km);
  if (v.plate) await page.getByLabel("Placa (opcional)").fill(v.plate);
  await page.getByRole("button", { name: "Agregar vehículo" }).click();
}

/** A section tab inside a vehicle (task 010d). */
export function vehicleTab(page: Page, name: VehicleTab) {
  return page.getByRole("navigation", { name: "Secciones del vehículo" }).getByRole("link", { name, exact: true });
}

/** One highlight card of the Resumen tab, by its title (a linked title adds ": action" to its name). */
export function highlightCard(page: Page, title: string) {
  return page
    .getByRole("region", { name: "Lo importante" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: new RegExp(`^${title}(:|$)`) }) });
}
