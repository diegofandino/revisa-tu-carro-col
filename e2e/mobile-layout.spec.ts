import { expect, test } from "@playwright/test";
import { signUpAndConfirm } from "./helpers/auth";
import { uniqueEmail } from "./helpers/mailpit";
import { addVehicle, vehicleTab } from "./helpers/vehicles";

// Runs on the iPhone 15 project (393 px wide): phone layout rules apply.

test("dialogs use the whole screen on a phone", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("dialogo"));
  await addVehicle(page, { alias: "Carro", km: "1000" });
  await vehicleTab(page, "Lecturas").click();
  await page
    .getByRole("region", { name: "Historial de lecturas" })
    .getByRole("button", { name: /Corregir/ })
    .click();

  const dialog = page.getByRole("dialog", { name: "Corregir lectura" });
  await expect(dialog).toBeVisible();
  const viewport = page.viewportSize();
  const box = await dialog.boundingBox();
  if (!viewport || !box) throw new Error("no geometry");
  expect(box.x).toBe(0);
  expect(box.y).toBe(0);
  expect(box.width).toBe(viewport.width);
  expect(box.height).toBe(viewport.height);

  // Buttons inside the dialog span its content width.
  const save = await dialog.getByRole("button", { name: "Guardar corrección" }).boundingBox();
  const cancel = await dialog.getByRole("button", { name: "Cancelar" }).boundingBox();
  expect(save?.width).toBeGreaterThan(viewport.width - 40);
  expect(cancel?.width).toBe(save?.width);
});

test("the vehicle tabs are a bar fixed at the bottom on a phone (T2)", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("barra"));
  await addVehicle(page, { alias: "Carro", km: "1000" });
  await expect(page.getByRole("heading", { name: "Carro", exact: true })).toBeVisible();
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("no viewport");

  const bar = page.getByRole("navigation", { name: "Secciones del vehículo" });
  const barBox = await bar.boundingBox();
  if (!barBox) throw new Error("no geometry");
  expect(barBox.x).toBe(0);
  expect(barBox.width).toBe(viewport.width);
  expect(Math.round(barBox.y + barBox.height)).toBe(viewport.height);

  const boxes = await Promise.all(
    (["Resumen", "Lecturas", "Mantenimientos", "Servicios"] as const).map((name) =>
      vehicleTab(page, name).boundingBox(),
    ),
  );
  const widths = boxes.map((b) => b?.width ?? 0);
  for (const b of boxes) {
    expect(b?.y).toBe(boxes[0]?.y); // one row
    expect(b?.height).toBeGreaterThanOrEqual(48);
    expect(Math.abs((b?.width ?? 0) - widths[0])).toBeLessThanOrEqual(1); // equal share
  }

  // Scrolled to the end, the last controls stay above the bar; Editar and Archivar share the row.
  const archive = page.getByRole("button", { name: "Archivar" });
  await archive.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const archiveBox = await archive.boundingBox();
  const editBox = await page.getByRole("link", { name: "Editar" }).boundingBox();
  const barNow = await bar.boundingBox();
  if (!archiveBox || !editBox || !barNow) throw new Error("no geometry");
  expect(archiveBox.y + archiveBox.height).toBeLessThanOrEqual(barNow.y);
  expect(editBox.y).toBe(archiveBox.y);
  expect(Math.abs(editBox.width - archiveBox.width)).toBeLessThanOrEqual(1);
  expect(editBox.height).toBe(archiveBox.height);
});

test("the tab bar hides while typing and the reading button spans the row", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("teclado"));
  await addVehicle(page, { alias: "Carro", km: "1000" });
  await vehicleTab(page, "Lecturas").click();
  const bar = page.getByRole("navigation", { name: "Secciones del vehículo" });
  const km = page.getByRole("form", { name: "Agregar lectura" }).getByLabel("Kilometraje");

  await km.focus();
  await expect(bar).toBeHidden();
  await km.blur();
  await expect(bar).toBeVisible();

  const viewport = page.viewportSize();
  const correct = await page
    .getByRole("region", { name: "Historial de lecturas" })
    .getByRole("button", { name: /Corregir/ })
    .boundingBox();
  expect(correct?.width).toBeGreaterThan((viewport?.width ?? 0) - 40);
});

test("buttons sharing a row have the same height", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("alturas"));
  await addVehicle(page, { alias: "Carro", km: "1000" });
  await vehicleTab(page, "Mantenimientos").click();
  const form = page.getByRole("form", { name: "Agregar mantenimiento" });
  await form.getByLabel("Mantenimiento").selectOption({ label: "Cambio de aceite" });
  await form.getByLabel("Cada cuántos km").fill("5000");
  await form.getByRole("button", { name: "Agregar mantenimiento" }).click();
  const rules = page.getByRole("region", { name: "Reglas vigentes" });
  const edit = await rules.getByRole("button", { name: /Editar/ }).boundingBox();
  const archive = await rules.getByRole("button", { name: /Archivar/ }).boundingBox();
  expect(edit?.y).toBe(archive?.y);
  expect(edit?.height).toBe(archive?.height);
  expect(edit?.height).toBeGreaterThanOrEqual(48);
});
