import { expect, type Page, test } from "@playwright/test";
import { signUpAndConfirm } from "./helpers/auth";
import { uniqueEmail } from "./helpers/mailpit";
import { addRule, addService, bogotaDate } from "./helpers/maintenance";
import { addVehicle } from "./helpers/vehicles";

/**
 * Task 014: every screen at phone widths (320, 375, 430 px) and desktop, with no horizontal page
 * scroll. Full-page screenshots go to e2e-screenshots/responsive/ (git-ignored) for a visual check.
 */
const DIR = "e2e-screenshots/responsive";
const WIDTHS = [320, 375, 430, 1280] as const;

async function checkPages(page: Page, pages: Record<string, string>) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 1000 ? 740 : 800 });
    for (const [name, path] of Object.entries(pages)) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth, `${name} at ${width} px scrolls sideways`).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `${DIR}/${width}-${name}.png`, fullPage: true });
    }
  }
}

test("guest screens fit every width", async ({ page }) => {
  test.setTimeout(90_000);
  await checkPages(page, {
    inicio: "/",
    ingresar: "/ingresar",
    registro: "/registro",
    recuperar: "/recuperar",
    // Never verified on GET: a made-up token only renders the confirm step.
    confirmar: "/auth/confirm?token_hash=pagina-de-prueba&type=email",
    "no-encontrada": "/pagina-que-no-existe",
  });
});

test("signed-in screens fit every width", async ({ page }) => {
  test.setTimeout(180_000);
  await signUpAndConfirm(page, uniqueEmail("una-cuenta-con-un-nombre-bastante-largo"));

  // Archived vehicle, so the archived list is not empty.
  await addVehicle(page, { class: "Moto", alias: "Moto vieja", km: "12000" });
  await expect(page.getByRole("heading", { name: "Moto vieja", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Archivar" }).click();
  await expect(page).toHaveURL(/\/panel$/);

  await addVehicle(page, { alias: "Carro de la casa con nombre largo", km: "45000", plate: "ABC123" });
  await expect(page.getByRole("heading", { name: "Carro de la casa con nombre largo", exact: true })).toBeVisible();
  const vehicle = new URL(page.url()).pathname;
  await addRule(page, "Cambio de aceite", "5000", "6");
  await addService(page, { type: "Cambio de aceite", date: bogotaDate(-200), km: "38000" });
  await expect(page).toHaveURL(new RegExp(`${vehicle}$`));
  await expect(page.getByRole("region", { name: "Lo importante" })).toBeVisible();

  await checkPages(page, {
    panel: "/panel",
    resumen: vehicle,
    lecturas: `${vehicle}/lecturas`,
    mantenimientos: `${vehicle}/reglas`,
    servicios: `${vehicle}/servicios`,
    editar: `${vehicle}/editar`,
    nuevo: "/panel/vehiculos/nuevo",
    archivados: "/panel/vehiculos/archivados",
    restablecer: "/restablecer",
  });
});
