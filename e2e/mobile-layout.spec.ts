import { expect, type Page, test } from "@playwright/test";
import { signUp, signUpAndConfirm } from "./helpers/auth";
import { latestAuthLinkPath, uniqueEmail } from "./helpers/mailpit";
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

test("the email-link Continuar button spans the card on a phone", async ({ page }) => {
  const email = uniqueEmail("boton-continuar");
  await signUp(page, email);
  await page.goto(await latestAuthLinkPath(email, "Confirma tu correo"));
  const heading = await page.getByRole("heading", { name: "Confirmar enlace" }).boundingBox();
  const button = await page.getByRole("button", { name: "Continuar" }).boundingBox();
  if (!heading || !button) throw new Error("no geometry");
  expect(button.x).toBe(heading.x);
  expect(Math.abs(button.width - heading.width)).toBeLessThanOrEqual(1);
  expect(button.height).toBeGreaterThanOrEqual(48);
});

test("the header shows the brand, the email truncated under it and a settings gear at 320 px", async ({ page }) => {
  const email = uniqueEmail("una-cuenta-con-un-nombre-bastante-largo");
  await signUpAndConfirm(page, email);
  await page.setViewportSize({ width: 320, height: 640 });

  const header = page.getByRole("banner");
  const brand = header.getByRole("link", { name: "Revisa Tu Carro" });
  const account = header.getByText(email);
  // Task 017f (Q21): the gear replaced "Salir" (now in Ajustes → Cuenta).
  const gear = header.getByRole("link", { name: "Ajustes", exact: true });
  await expect(header.getByRole("button", { name: "Salir" })).toHaveCount(0);
  await expect(account).toBeVisible();
  await expect(header).toContainText(`Cuenta: ${email}`); // full address stays in the DOM
  // Icon only on phones: the "Ajustes" text is not drawn (the link is named by aria-label).
  await expect(gear.locator("svg")).toBeVisible();
  await expect(gear.locator("svg")).toHaveAttribute("aria-hidden", "true");
  await expect(gear.getByText("Ajustes")).toHaveCSS("clip-path", "inset(50%)");

  const brandBox = await brand.boundingBox();
  const accountBox = await account.boundingBox();
  const gearBox = await gear.boundingBox();
  const headerBox = await header.boundingBox();
  if (!brandBox || !accountBox || !gearBox || !headerBox) throw new Error("no geometry");
  // Email under the brand, both left of the button; one row, nothing past the right edge.
  expect(accountBox.y).toBeGreaterThanOrEqual(brandBox.y + brandBox.height - 1);
  expect(Math.abs(accountBox.x - brandBox.x)).toBeLessThanOrEqual(1);
  expect(accountBox.x + accountBox.width).toBeLessThanOrEqual(gearBox.x);
  expect(gearBox.x + gearBox.width).toBeLessThanOrEqual(320);
  expect(gearBox.y).toBeGreaterThanOrEqual(headerBox.y);
  expect(gearBox.y + gearBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
  // Brand link: tap target ≥ 24 px (WCAG 2.5.8). Gear: touch target ≥ 44 × 44 (WCAG 2.5.5).
  expect(brandBox.height).toBeGreaterThanOrEqual(24);
  expect(gearBox.width).toBeGreaterThanOrEqual(44);
  expect(gearBox.height).toBeGreaterThanOrEqual(44);
  // Truncated, not wrapped, and no horizontal page scroll.
  expect(await account.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(accountBox.height).toBeLessThan(brandBox.height + 4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // Focus shows a visible brand-green ring. Tab is inert in this WebKit emulation, so focus by script
  // on a fresh page (no pointer interaction yet), which WebKit treats as :focus-visible.
  await page.goto("/panel");
  await gear.focus();
  await expect(gear).toBeFocused();
  expect(await gear.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  await expect(gear).toHaveCSS("outline-style", "solid");
  await expect(gear).toHaveCSS("outline-width", "3px");
  await expect(gear).toHaveCSS("outline-color", "rgb(52, 211, 153)");
});

test("from 40rem the settings gear shows its Ajustes label next to the icon", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("ajustes-ancho"));
  await page.setViewportSize({ width: 800, height: 700 });
  const gear = page.getByRole("banner").getByRole("link", { name: "Ajustes", exact: true });
  await expect(gear.getByText("Ajustes")).toHaveCSS("clip-path", "none");
  const icon = await gear.locator("svg").boundingBox();
  const label = await gear.getByText("Ajustes").boundingBox();
  if (!icon || !label) throw new Error("no geometry");
  expect(label.width).toBeGreaterThan(20);
  expect(label.x).toBeGreaterThan(icon.x + icon.width - 1);
});

/** The auth layout fills the viewport (no blank strip) and nothing scrolls sideways. */
async function expectAuthFillsViewport(page: Page, width: number) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("no viewport");
  const shell = await page.locator(".auth-shell").boundingBox();
  const main = await page.getByRole("main").boundingBox();
  if (!shell || !main) throw new Error("no geometry");
  expect(shell.height).toBeGreaterThanOrEqual(viewport.height);
  // The main area reaches the bottom of the screen.
  expect(Math.round(main.y + main.height)).toBeGreaterThanOrEqual(viewport.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

for (const width of [320, 375, 430]) {
  test(`auth screens fill the viewport with no horizontal scroll at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    // Never verified on GET: a made-up token only renders the confirm step.
    for (const path of [
      "/ingresar",
      "/registro",
      "/recuperar",
      "/auth/confirm?token_hash=pagina-de-prueba&type=email",
      "/pagina-que-no-existe",
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectAuthFillsViewport(page, width);
    }
  });
}

test("the reset-password and in-panel 404 screens fill the viewport at 320 px", async ({ page }) => {
  await signUpAndConfirm(page, uniqueEmail("restablecer-alto"));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/restablecer");
  await expect(page.getByRole("heading", { name: "Elige una nueva contraseña" })).toBeVisible();
  await expectAuthFillsViewport(page, 320);

  // A 404 inside the panel uses the same full-height screen, with a single header.
  await page.goto("/panel/vehiculos/00000000-0000-4000-8000-000000000000");
  await expect(page.getByRole("heading", { name: "No encontramos esta página" })).toBeVisible();
  await expect(page.getByRole("banner")).toHaveCount(1);
  await expectAuthFillsViewport(page, 320);
});

test("on desktop the auth card is a centered raised box with a hairline border", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/ingresar");
  await expect(page.getByRole("heading", { name: "Ingresar" })).toBeVisible();
  await expectAuthFillsViewport(page, 1280);

  const card = page.locator(".auth-card");
  await expect(card).toHaveCSS("border-top-width", "1px");
  await expect(card).toHaveCSS("border-top-style", "solid");
  await expect(card).toHaveCSS("border-top-color", "rgb(38, 45, 54)");
  await expect(card).toHaveCSS("background-color", "rgb(22, 27, 33)");
  const box = await card.boundingBox();
  if (!box) throw new Error("no geometry");
  expect(box.width).toBeLessThan(1280);
  // Same space on both sides (within a pixel of rounding).
  expect(Math.abs(box.x - (1280 - (box.x + box.width)))).toBeLessThanOrEqual(1);
});
