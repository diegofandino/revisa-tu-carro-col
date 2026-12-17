import { expect, type Page, test } from "@playwright/test";
import { PASSWORD, signOut, signUpAndConfirm } from "./helpers/auth";
import { uniqueEmail } from "./helpers/mailpit";
import { localSupabase } from "./helpers/supabase";

// "Avisos" card (task 017c). Real push delivery cannot be automated: the browser push APIs are stubbed
// in the page (service worker registration, PushManager, Notification) with a synthetic endpoint and
// keys; the Server Actions, the definer function and RLS run for real against the local stack.
// "Enviar aviso de prueba" is never pressed here: it would POST to the (fake) Apple endpoint.

type StubMode = "supported" | "denied" | "unsupported";

/** Runs before any page script. The fake subscription survives reloads (localStorage). */
async function stubPush(page: Page, mode: StubMode) {
  await page.addInitScript((mode: StubMode) => {
    if (mode === "unsupported") {
      // iPhone Safari outside the home-screen app: no PushManager.
      Object.defineProperty(window, "PushManager", { value: undefined, configurable: true });
      return;
    }
    const KEY = "e2e-fake-push-endpoint";
    const P256DH = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
    const AUTH = "tBHItJI5svbpez7KI4CCXg";
    let permission: NotificationPermission =
      mode === "denied" ? "denied" : localStorage.getItem(KEY) ? "granted" : "default";
    const makeSub = (endpoint: string) => ({
      endpoint,
      toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: P256DH, auth: AUTH } }),
      unsubscribe: async () => {
        localStorage.removeItem(KEY);
        return true;
      },
    });
    const pushManager = {
      getSubscription: async () => {
        const endpoint = localStorage.getItem(KEY);
        return endpoint ? makeSub(endpoint) : null;
      },
      subscribe: async () => {
        if (permission === "denied") throw new DOMException("denied", "NotAllowedError");
        permission = "granted";
        const endpoint = `https://web.push.apple.com/e2e-fake-${crypto.randomUUID()}`;
        localStorage.setItem(KEY, endpoint);
        return makeSub(endpoint);
      },
    };
    const registration = { scope: `${location.origin}/`, pushManager };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        register: async () => registration,
        getRegistration: async () => registration,
        ready: Promise.resolve(registration),
      },
    });
    Object.defineProperty(window, "PushManager", { configurable: true, value: class PushManager {} });
    const fakeNotification = function Notification() {};
    Object.defineProperty(fakeNotification, "permission", { get: () => permission });
    Object.defineProperty(window, "Notification", { configurable: true, value: fakeNotification });
  }, mode);
}

/** Registers an endpoint for a user through the real definer function, with their own session. */
async function registerAs(email: string, endpoint: string) {
  const supabase = localSupabase();
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (signInError) throw new Error("could not sign in the e2e user");
  const { error } = await supabase.rpc("register_push_subscription", {
    p_endpoint: endpoint,
    p_p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    p_auth: "tBHItJI5svbpez7KI4CCXg",
  });
  await supabase.auth.signOut({ scope: "local" });
  if (error) throw new Error("could not register the endpoint");
}

/** The user's rows, read through RLS with their own session on a separate client (not the browser's). */
async function ownEndpoints(email: string): Promise<string[]> {
  const supabase = localSupabase();
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (signInError) throw new Error("could not sign in the e2e user");
  const { data, error } = await supabase.from("push_subscriptions").select("endpoint");
  await supabase.auth.signOut({ scope: "local" });
  if (error) throw new Error("could not read push_subscriptions");
  return (data ?? []).map((r) => r.endpoint as string);
}

const card = (page: Page) => page.getByRole("region", { name: "Avisos" });
const fakeEndpoint = (page: Page) => page.evaluate(() => localStorage.getItem("e2e-fake-push-endpoint"));

async function activate(page: Page) {
  await card(page).getByRole("button", { name: "Activar avisos" }).click();
  await expect(card(page).getByRole("status")).toContainText("Avisos activados en este dispositivo.");
  await expect(card(page).getByRole("button", { name: "Enviar aviso de prueba" })).toBeVisible();
}

test("in the browser (not installed) the card explains how to add the app to the home screen", async ({ page }) => {
  await stubPush(page, "unsupported");
  await signUpAndConfirm(page, uniqueEmail("avisos-safari"));
  await expect(card(page)).toContainText("agrega Revisa Tu Carro a tu pantalla de inicio desde Safari");
  await expect(card(page).getByRole("listitem")).toHaveCount(3);
  await expect(card(page).getByRole("button")).toHaveCount(0);
});

test("permission denied: shows how to re-enable it in Ajustes, with no button that cannot work", async ({ page }) => {
  await stubPush(page, "denied");
  await signUpAndConfirm(page, uniqueEmail("avisos-denegados"));
  await expect(card(page)).toContainText("Bloqueaste los avisos");
  await expect(card(page)).toContainText("Ajustes");
  await expect(card(page).getByRole("button")).toHaveCount(0);
});

test("Activar avisos stores the device; it stays on after a reload; Desactivar removes it", async ({ page }) => {
  const email = uniqueEmail("avisos-activar");
  await stubPush(page, "supported");
  await signUpAndConfirm(page, email);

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
  await signUpAndConfirm(page, email);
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
  await signUpAndConfirm(page, email);
  await activate(page);
  const endpoint = await fakeEndpoint(page);

  // The Server Action request (POST to the page) fails at the network level.
  await page.route("**/panel", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await card(page).getByRole("button", { name: "Desactivar" }).click();
  await expect(card(page).getByRole("status")).toContainText("No pudimos desactivar los avisos");
  await expect(card(page).getByRole("button", { name: "Desactivar" })).toBeVisible();
  expect(await fakeEndpoint(page)).toBe(endpoint);
  await page.unroute("**/panel");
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
  await signUpAndConfirm(page, ana);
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
