import { devices, expect, type Page, test } from "@playwright/test";
import { signUpAndConfirm } from "./helpers/auth";
import { uniqueEmail } from "./helpers/mailpit";
import { addRule } from "./helpers/maintenance";
import { addVehicle, highlightCard, vehicleTab } from "./helpers/vehicles";

// Sections of a vehicle as tabs, and the Resumen hero + cards (task 010d).

const TABS = [
  { name: "Resumen", heading: "Carro" },
  { name: "Lecturas", heading: "Lecturas de Carro" },
  { name: "Mantenimientos", heading: "Mantenimientos de Carro" },
  { name: "Servicios", heading: "Servicios de Carro" },
] as const;

async function expectCurrent(page: Page, current: (typeof TABS)[number]["name"]) {
  for (const { name } of TABS) {
    if (name === current) await expect(vehicleTab(page, name)).toHaveAttribute("aria-current", "page");
    else await expect(vehicleTab(page, name)).not.toHaveAttribute("aria-current");
  }
}

test("T1 + T4: every section has the tabs, marks the current one, and back/deep links work", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("pestanas"));
  await addVehicle(page, { alias: "Carro", km: "1000" });
  await expect(page).toHaveURL(/\/panel\/vehiculos\/[0-9a-f-]{36}$/);
  const vehicleUrl = new URL(page.url()).pathname;

  for (const { name, heading } of TABS) {
    await vehicleTab(page, name).click();
    await expect(page.getByRole("heading", { name: heading, exact: true, level: 1 })).toBeVisible();
    await expectCurrent(page, name);
  }

  await page.goBack();
  await expect(page.getByRole("heading", { name: "Mantenimientos de Carro", level: 1 })).toBeVisible();
  await expectCurrent(page, "Mantenimientos");

  await page.goto(`${vehicleUrl}/lecturas`);
  await expect(page.getByRole("form", { name: "Agregar lectura" })).toBeVisible();
  await expectCurrent(page, "Lecturas");

  // Editar belongs to Resumen.
  await vehicleTab(page, "Resumen").click();
  await page.getByRole("link", { name: "Editar" }).click();
  await expect(page.getByRole("heading", { name: "Editar Carro" })).toBeVisible();
  await expectCurrent(page, "Resumen");

  await page.getByRole("link", { name: "← Mis vehículos" }).click();
  await expect(page).toHaveURL(/\/panel$/);
});

test("T7: Resumen shows the vehicle hero and the cards with what matters", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("resumen"));
  await addVehicle(page, { alias: "Carro", km: "1000", plate: "abc 123" });
  await expect(page.getByRole("heading", { name: "Carro", exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText("ABC123")).toBeVisible();

  // Without rules: one card to configure them, plus km and usage.
  await expect(highlightCard(page, "Kilometraje")).toContainText("1.000 km");
  await expect(highlightCard(page, "Uso promedio")).toContainText("Faltan lecturas");
  await expect(highlightCard(page, "Estado")).toHaveCount(0);
  await expect(highlightCard(page, "Mantenimientos")).toContainText("Configura sus mantenimientos");

  // A rule without a service: the status and the next item point to registering it.
  await addRule(page, "SOAT");
  await expect(highlightCard(page, "Mantenimientos")).toHaveCount(0);
  await expect(highlightCard(page, "Estado")).toContainText("Sin registro");
  await expect(highlightCard(page, "Estado")).toContainText("1 sin registro");
  await expect(highlightCard(page, "Lo próximo")).toContainText("SOAT");
  await page.getByRole("link", { name: "Lo próximo: SOAT" }).click();
  await expect(
    page.getByRole("form", { name: "Registrar servicio" }).getByLabel("Mantenimiento").locator("option:checked"),
  ).toHaveText("SOAT");
  await expectCurrent(page, "Servicios");

  // The km card leads to Lecturas.
  await vehicleTab(page, "Resumen").click();
  await page.getByRole("link", { name: "Kilometraje: actualizar" }).click();
  await expect(page.getByRole("heading", { name: "Lecturas de Carro" })).toBeVisible();
});

test("T6: an archived vehicle keeps its tabs but its forms stay disabled", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("pestanas-archivo"));
  await addVehicle(page, { alias: "Carro", km: "1000" });
  await page.getByRole("button", { name: "Archivar" }).click();
  await expect(page).toHaveURL(/\/panel$/);
  await page.goto("/panel/vehiculos/archivados");
  await page.getByRole("link", { name: "Carro", exact: true }).click();

  await expect(page.getByText("Este vehículo está archivado.")).toBeVisible();
  await expect(page.getByRole("link", { name: "← Archivados" })).toBeVisible();
  await vehicleTab(page, "Lecturas").click();
  await expect(page.getByText("Desarchiva el vehículo para agregar lecturas.")).toBeVisible();
  await expect(page.getByRole("form", { name: "Agregar lectura" })).toHaveCount(0);
  await vehicleTab(page, "Servicios").click();
  await expect(page.getByText("Desarchiva el vehículo para registrar servicios.")).toBeVisible();
  await expectCurrent(page, "Servicios");
});

test("T5: another account gets 404 on every tab of the vehicle", async ({ page: owner, browser }) => {
  await signUpAndConfirm(owner, uniqueEmail("pestanas-dueno"));
  await addVehicle(owner, { alias: "Privado", km: "1000" });
  await expect(owner).toHaveURL(/\/panel\/vehiculos\/[0-9a-f-]{36}$/);
  const vehicleUrl = new URL(owner.url()).pathname;

  const other = await browser.newContext({ ...devices["iPhone 15"], baseURL: "http://127.0.0.1:3100" });
  const intruder = await other.newPage();
  await signUpAndConfirm(intruder, uniqueEmail("pestanas-intruso"));
  for (const path of ["", "/lecturas", "/reglas", "/servicios", "/editar"]) {
    const response = await intruder.goto(`${vehicleUrl}${path}`);
    expect(response?.status()).toBe(404);
    await expect(intruder.getByRole("heading", { name: "No encontramos esta página" })).toBeVisible();
    await expect(intruder.getByText("Privado")).toHaveCount(0);
    await expect(intruder.getByRole("navigation", { name: "Secciones del vehículo" })).toHaveCount(0);
  }
  await other.close();
});
