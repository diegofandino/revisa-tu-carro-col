import { expect, type Page, test } from "@playwright/test";
import { openSettings, signOut, signUpAndConfirm } from "./helpers/auth";
import { uniqueEmail } from "./helpers/mailpit";
import { fakeEndpoint, ownEndpoints, registerAs, stubPush } from "./helpers/push";

// "Avisos" card (task 017c), in Ajustes since task 017f. Push APIs are stubbed (helpers/push.ts).
// "Enviar aviso de prueba" is never pressed here: it would POST to the (fake) Apple endpoint.

const card = (page: Page) => page.getByRole("region", { name: "Avisos" });

/** Sign up (lands on Inicio) and open Ajustes, where the card lives. */
async function signUpToSettings(page: Page, email: string) {
  await signUpAndConfirm(page, email);
  await openSettings(page);
}

async function activate(page: Page) {
  await card(page).getByRole("button", { name: "Activar avisos" }).click();
  await expect(card(page).getByRole("status")).toContainText("Avisos activados en este dispositivo.");
  await expect(card(page).getByRole("button", { name: "Enviar aviso de prueba" })).toBeVisible();
}

test("in the browser (not installed) the card explains how to add the app to the home screen", async ({ page }) => {
  await stubPush(page, "unsupported");
  await signUpToSettings(page, uniqueEmail("avisos-safari"));
  await expect(card(page)).toContainText("agrega Revisa Tu Carro a tu pantalla de inicio desde Safari");
  await expect(card(page).getByRole("listitem")).toHaveCount(3);
  await expect(card(page).getByRole("button")).toHaveCount(0);
});

test("permission denied: shows how to re-enable it in Ajustes, with no button that cannot work", async ({ page }) => {
  await stubPush(page, "denied");
  await signUpToSettings(page, uniqueEmail("avisos-denegados"));
  await expect(card(page)).toContainText("Bloqueaste los avisos");
  await expect(card(page)).toContainText("Ajustes");
  await expect(card(page).getByRole("button")).toHaveCount(0);
});

test("Activar avisos stores the device; it stays on after a reload; Desactivar removes it", async ({ page }) => {
  const email = uniqueEmail("avisos-activar");
  await stubPush(page, "supported");
  await signUpToSettings(page, email);

  await expect(card(page)).toContainText("Te avisamos en este dispositivo");
  await activate(page);
  const endpoint = await fakeEndpoint(page);
  expect(await ownEndpoints(email)).toEqual([endpoint]);

  await page.reload();
  await expect(card(page)).toContainText("Avisos activados en este dispositivo");
  await expect(card(page).getByRole("button", { name: "Desactivar" })).toBeVisible();

  await card(page).getByRole("button", { name: "Desactivar" }).click();
  await expect(card(page).getByRole("status")).toContainText("Avisos desactivados en este dispositivo.");
  await expect(card(page).getByRole("button", { name: "Activar avisos" })).toBeVisible();
  expect(await fakeEndpoint(page)).toBeNull();
  expect(await ownEndpoints(email)).toEqual([]);
});

test("Salir unsubscribes this device and deletes its row before signing out", async ({ page }) => {
  const email = uniqueEmail("avisos-salir");
  await stubPush(page, "supported");
  await signUpToSettings(page, email);
  await activate(page);
  expect(await ownEndpoints(email)).toHaveLength(1);

  await signOut(page);
  expect(await fakeEndpoint(page)).toBeNull();
  expect(await ownEndpoints(email)).toEqual([]);
});

test("Desactivar: if the server call fails, the device stays subscribed and the card stays on (F3)", async ({
  page,
}) => {
  const email = uniqueEmail("avisos-desactivar-falla");
  await stubPush(page, "supported");
  await signUpToSettings(page, email);
  await activate(page);
  const endpoint = await fakeEndpoint(page);

  // The Server Action request (POST to the page) fails at the network level.
  await page.route("**/panel/ajustes", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await card(page).getByRole("button", { name: "Desactivar" }).click();
  await expect(card(page).getByRole("status")).toContainText("No pudimos desactivar los avisos");
  await expect(card(page).getByRole("button", { name: "Desactivar" })).toBeVisible();
  expect(await fakeEndpoint(page)).toBe(endpoint);
  await page.unroute("**/panel/ajustes");
  expect(await ownEndpoints(email)).toEqual([endpoint]);
});

test("Salir on a shared device that now belongs to another user keeps their subscription (F3)", async ({
  page,
  browser,
}) => {
  const ana = uniqueEmail("avisos-compartido-ana");
  const beto = uniqueEmail("avisos-compartido-beto");
  const other = await browser.newContext();
  await signUpAndConfirm(await other.newPage(), beto);
  await other.close();

  await stubPush(page, "supported");
  await signUpToSettings(page, ana);
  await activate(page);
  const endpoint = await fakeEndpoint(page);
  if (!endpoint) throw new Error("no fake endpoint");
  // Beto subscribes on the same phone (another browser session there): the endpoint moves to him.
  await registerAs(beto, endpoint);

  await signOut(page);
  // Ana had no row any more, so the browser was not unsubscribed and Beto keeps receiving notices.
  expect(await fakeEndpoint(page)).toBe(endpoint);
  expect(await ownEndpoints(beto)).toEqual([endpoint]);
  expect(await ownEndpoints(ana)).toEqual([]);
});

test("the service worker is served uncached, outside the proxy, with its own strict CSP", async ({ request }) => {
  const response = await request.get("/sw.js");
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-cache");
  expect(response.headers()["content-type"]).toContain("javascript");
  expect(response.headers()["content-security-policy"]).toBe(
    "default-src 'self'; script-src 'self'; object-src 'none'",
  );
  const body = await response.text();
  expect(body).toContain('addEventListener("notificationclick"');
  expect(body).not.toContain('addEventListener("fetch"');
});
