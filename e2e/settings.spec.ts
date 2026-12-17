import { expect, type Page, test } from "@playwright/test";
import { openSettings, signOut, signUpAndConfirm } from "./helpers/auth";
import { uniqueEmail } from "./helpers/mailpit";
import { fakeEndpoint, ownEndpoints, stubPush } from "./helpers/push";

// Task 017f: Ajustes page (Avisos, Cuenta) and the first-run notifications sheet on Inicio.
// Push APIs are stubbed (helpers/push.ts); `standalone: true` pretends to be the installed app.

const SNOOZE_KEY = "rtc:first-run-push:snoozed-at";
const DAY = 24 * 60 * 60 * 1000;

const sheet = (page: Page) => page.getByRole("dialog", { name: "¿Te avisamos cuando se acerque un mantenimiento?" });

/** Waits until the app asked whether it runs standalone, i.e. the sheet's decision has run. */
async function decisionRan(page: Page) {
  await page.waitForFunction(() => (window as unknown as { __e2eStandaloneChecked: boolean }).__e2eStandaloneChecked);
  // The decision is async (service worker + subscription lookups): let it settle.
  await page.waitForLoadState("networkidle");
}

test("the gear opens Ajustes with Avisos and Cuenta; Inicio has no Avisos card", async ({ page }) => {
  const email = uniqueEmail("ajustes");
  await stubPush(page, "supported");
  await signUpAndConfirm(page, email);

  // Inicio: no card, no header Salir (Q21).
  await expect(page.getByRole("region", { name: "Avisos" })).toHaveCount(0);
  await expect(page.getByRole("banner").getByRole("button", { name: "Salir" })).toHaveCount(0);

  const gear = page.getByRole("banner").getByRole("link", { name: "Ajustes" });
  await expect(gear).toHaveAttribute("href", "/panel/ajustes");
  await expect(gear.locator("svg")).toHaveAttribute("aria-hidden", "true");
  await gear.click();
  await expect(page).toHaveURL(/\/panel\/ajustes$/);
  await expect(page).toHaveTitle(/^Ajustes \| /);
  await expect(page.getByRole("heading", { name: "Ajustes", level: 1 })).toBeVisible();

  const avisos = page.getByRole("region", { name: "Avisos" });
  await expect(avisos.getByRole("heading", { level: 2, name: "Avisos" })).toBeVisible();
  await expect(avisos).toContainText("Te avisamos una vez por etapa");
  await expect(avisos.getByRole("button", { name: "Activar avisos" })).toBeVisible();

  const cuenta = page.getByRole("region", { name: "Cuenta" });
  await expect(cuenta.getByRole("heading", { level: 2, name: "Cuenta" })).toBeVisible();
  await expect(cuenta).toContainText(email);
  await expect(cuenta.getByRole("button", { name: "Salir" })).toBeVisible();

  // Sections come in a fixed order: Avisos, then Cuenta.
  const headings = await page.getByRole("heading", { level: 2 }).allTextContents();
  expect(headings).toEqual(["Avisos", "Cuenta"]);
  await page.screenshot({ path: "e2e-screenshots/settings/ajustes.png", fullPage: true });

  await page.getByRole("link", { name: "← Mis vehículos" }).click();
  await expect(page).toHaveURL(/\/panel$/);
});

test("Salir from Ajustes removes this device's row and signs out", async ({ page }) => {
  const email = uniqueEmail("ajustes-salir");
  await stubPush(page, "supported");
  await signUpAndConfirm(page, email);
  await openSettings(page);
  await page.getByRole("region", { name: "Avisos" }).getByRole("button", { name: "Activar avisos" }).click();
  await expect(page.getByRole("region", { name: "Avisos" })).toContainText("Avisos activados en este dispositivo");
  expect(await ownEndpoints(email)).toHaveLength(1);

  await signOut(page);
  expect(await fakeEndpoint(page)).toBeNull();
  expect(await ownEndpoints(email)).toEqual([]);
  await page.goto("/panel/ajustes");
  await expect(page).toHaveURL(/\/ingresar\?next=/);
});

test("Ajustes fits 320–430 px without sideways scroll", async ({ page }) => {
  await stubPush(page, "supported");
  await signUpAndConfirm(page, uniqueEmail("una-cuenta-con-un-nombre-bastante-largo-ajustes"));
  await openSettings(page);
  for (const width of [320, 375, 430]) {
    await page.setViewportSize({ width, height: 740 });
    await expect(page.getByRole("region", { name: "Cuenta" }).getByRole("button", { name: "Salir" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test.describe("first-run sheet", () => {
  test("installed app, never asked: the sheet appears; Ahora no hides it, also in a new tab", async ({
    page,
    context,
  }) => {
    await stubPush(context, "supported", { standalone: true });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-ahora-no"));

    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).getByRole("button", { name: "Activar avisos" })).toBeFocused();
    // Bottom sheet: pinned to the bottom edge and as wide as the phone (once the slide-in is over).
    await sheet(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const box = await sheet(page).boundingBox();
    const viewport = page.viewportSize();
    if (!box || !viewport) throw new Error("no geometry");
    expect(Math.round(box.y + box.height)).toBe(viewport.height);
    expect(Math.round(box.width)).toBe(viewport.width);
    await page.screenshot({ path: "e2e-screenshots/settings/first-run-sheet.png" });

    const before = Date.now();
    await sheet(page).getByRole("button", { name: "Ahora no" }).click();
    await expect(sheet(page)).toHaveCount(0);
    const stored = Number(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY));
    expect(stored).toBeGreaterThanOrEqual(before - 1000);
    expect(stored).toBeLessThanOrEqual(Date.now() + 1000);

    await page.reload();
    await decisionRan(page);
    await expect(sheet(page)).toHaveCount(0);

    // A new tab (new session, same device storage): still snoozed.
    const other = await context.newPage();
    await other.goto("/panel");
    await decisionRan(other);
    await expect(sheet(other)).toHaveCount(0);
  });

  test("after 30 days the snooze expires and the sheet is offered again", async ({ page, context }) => {
    await stubPush(context, "supported", { standalone: true });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-30-dias"));
    await sheet(page).getByRole("button", { name: "Ahora no" }).click();
    await page.evaluate(({ key, at }) => localStorage.setItem(key, String(at)), {
      key: SNOOZE_KEY,
      at: Date.now() - 30 * DAY - 60_000,
    });
    const next = await context.newPage();
    await next.goto("/panel");
    await expect(sheet(next)).toBeVisible();
  });

  test("Activar avisos from the sheet subscribes this device and announces it", async ({ page, context }) => {
    const email = uniqueEmail("primera-vez-activar");
    await stubPush(context, "supported", { standalone: true });
    await signUpAndConfirm(page, email);

    await sheet(page).getByRole("button", { name: "Activar avisos" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Avisos activados en este dispositivo." })).toBeVisible();
    const endpoint = await fakeEndpoint(page);
    expect(endpoint).not.toBeNull();
    expect(await ownEndpoints(email)).toEqual([endpoint]);
    // Decided, not snoozed.
    expect(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY)).toBeNull();

    // Permission is now granted: never offered again, even in a new session.
    const next = await context.newPage();
    await next.goto("/panel");
    await decisionRan(next);
    await expect(sheet(next)).toHaveCount(0);
    await openSettings(next);
    await expect(next.getByRole("region", { name: "Avisos" })).toContainText("Avisos activados en este dispositivo");
  });

  test("not installed (browser tab): no sheet", async ({ page }) => {
    await stubPush(page, "supported", { standalone: false });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-pestana"));
    await decisionRan(page);
    await expect(sheet(page)).toHaveCount(0);
  });

  test("permission already denied: no sheet", async ({ page }) => {
    await stubPush(page, "denied", { standalone: true });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-denegado"));
    await decisionRan(page);
    await expect(sheet(page)).toHaveCount(0);
  });

  test("never twice in one session", async ({ page }) => {
    await stubPush(page, "supported", { standalone: true });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-sesion"));
    await expect(sheet(page)).toBeVisible();
    // Leaving without answering (a reload) is not a snooze, but the session already saw it.
    await page.reload();
    await decisionRan(page);
    await expect(sheet(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY)).toBeNull();
  });

  test("never on other pages: a fresh session on Ajustes gets no sheet, the same session on Inicio does", async ({
    page,
    context,
  }) => {
    await stubPush(context, "supported", { standalone: true });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-otra-pagina"));
    await expect(sheet(page)).toBeVisible();
    await page.close();

    // New tab = new session (no "shown" flag), never snoozed, permission still "default".
    const fresh = await context.newPage();
    await fresh.goto("/panel/ajustes");
    await expect(fresh.getByRole("heading", { name: "Ajustes", level: 1 })).toBeVisible();
    await decisionRan(fresh);
    await expect(sheet(fresh)).toHaveCount(0);
    // Every condition still holds, so Inicio offers it: only the page kept it away on Ajustes.
    await fresh.getByRole("link", { name: "← Mis vehículos" }).click();
    await expect(sheet(fresh)).toBeVisible();
  });

  test("the sheet waits for an active service worker, then Activar avisos works on the first tap (F1)", async ({
    page,
  }) => {
    const email = uniqueEmail("primera-vez-sw-lento");
    await stubPush(page, "supported", { standalone: true, activateAfterMs: 3000 });
    await signUpAndConfirm(page, email);
    await page.waitForFunction(() => (window as unknown as { __e2eSwRegistered: boolean }).__e2eSwRegistered);
    // Registered but still installing: no sheet yet (a tap now would hit InvalidStateError).
    expect(await page.evaluate(() => (window as unknown as { __e2eSwActive: boolean }).__e2eSwActive)).toBe(false);
    await expect(sheet(page)).toHaveCount(0);

    await expect(sheet(page)).toBeVisible({ timeout: 10_000 });
    expect(await page.evaluate(() => (window as unknown as { __e2eSwActive: boolean }).__e2eSwActive)).toBe(true);
    await sheet(page).getByRole("button", { name: "Activar avisos" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Avisos activados en este dispositivo." })).toBeVisible();
    expect(await ownEndpoints(email)).toEqual([await fakeEndpoint(page)]);
  });

  test("while activating, Escape and Ahora no cannot dismiss it and nothing is snoozed (F2)", async ({ page }) => {
    const email = uniqueEmail("primera-vez-pendiente");
    await stubPush(page, "supported", { standalone: true, subscribeDelayMs: 2500 });
    await signUpAndConfirm(page, email);
    await sheet(page).getByRole("button", { name: "Activar avisos" }).click();
    await expect(sheet(page).getByRole("button", { name: "Activando…" })).toBeDisabled();
    await expect(sheet(page).getByRole("button", { name: "Ahora no" })).toBeDisabled();

    await page.keyboard.press("Escape");
    await page.mouse.click(10, 10); // backdrop (pointer fallback)
    await expect(sheet(page)).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY)).toBeNull();

    // The activation finishes and decides: subscribed, closed, still no snooze.
    await expect(sheet(page)).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByRole("status").filter({ hasText: "Avisos activados en este dispositivo." })).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY)).toBeNull();
    expect(await ownEndpoints(email)).toHaveLength(1);
  });

  test("No permitir in the iOS dialog: denied note, no snooze, never offered again", async ({ page, context }) => {
    const email = uniqueEmail("primera-vez-no-permitir");
    await stubPush(context, "deny-on-prompt", { standalone: true });
    await signUpAndConfirm(page, email);
    await sheet(page).getByRole("button", { name: "Activar avisos" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "No activaste los avisos" })).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY)).toBeNull();
    expect(await ownEndpoints(email)).toEqual([]);

    // A new session on the same device: permission is "denied" now, so the sheet never returns.
    const next = await context.newPage();
    await next.goto("/panel");
    await decisionRan(next);
    await expect(sheet(next)).toHaveCount(0);
  });

  test("the server refuses: error in the sheet, focus back on Activar avisos, no orphan subscription", async ({
    page,
  }) => {
    const email = uniqueEmail("primera-vez-rechazo");
    await stubPush(page, "supported", { standalone: true });
    await signUpAndConfirm(page, email);
    await expect(sheet(page)).toBeVisible();

    // The Server Action request (POST to the page) fails at the network level.
    await page.route("**/panel", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
    const activar = sheet(page).getByRole("button", { name: "Activar avisos" });
    await activar.click();
    await expect(sheet(page).getByRole("status")).toContainText("No pudimos activar los avisos");
    await expect(sheet(page)).toBeVisible();
    await expect(activar).toBeFocused();
    await page.unroute("**/panel");
    expect(await fakeEndpoint(page)).toBeNull(); // the browser subscription was undone
    expect(await ownEndpoints(email)).toEqual([]);
    expect(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY)).toBeNull();
  });

  test("reduced motion: the sheet does not slide in, it only fades", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await stubPush(page, "supported", { standalone: true });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-sin-movimiento"));
    await expect(sheet(page)).toBeVisible();
    const style = await sheet(page).evaluate((el) => {
      const s = getComputedStyle(el);
      return { transform: s.transform, property: s.transitionProperty, duration: s.transitionDuration };
    });
    expect(style.transform).toBe("none");
    expect(style.property).toBe("opacity");
    expect(style.duration).toBe("0.1s");
  });

  test("keyboard: focus starts in the sheet, Escape = Ahora no, focus goes back to the page", async ({ page }) => {
    await stubPush(page, "supported", { standalone: true });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-teclado"));
    await expect(sheet(page)).toBeVisible();
    const activar = sheet(page).getByRole("button", { name: "Activar avisos" });
    await expect(activar).toBeFocused();
    // Modal: the page behind is inert (the gear cannot take focus while the sheet is open).
    const gear = page.getByRole("banner").getByRole("link", { name: "Ajustes" });
    await gear.focus();
    await expect(gear).not.toBeFocused();

    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY)).not.toBeNull();
    // Focus is back on the page (not lost in the removed dialog), and the page is usable again.
    expect(
      await page.evaluate(
        () => document.activeElement?.isConnected === true && !document.activeElement.closest("dialog"),
      ),
    ).toBe(true);
    await gear.focus();
    await expect(gear).toBeFocused();
  });

  test("tapping the backdrop is the same as Ahora no", async ({ page }) => {
    await stubPush(page, "supported", { standalone: true });
    await signUpAndConfirm(page, uniqueEmail("primera-vez-fondo"));
    await expect(sheet(page)).toBeVisible();
    await page.mouse.click(10, 10);
    await expect(sheet(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), SNOOZE_KEY)).not.toBeNull();
  });
});
