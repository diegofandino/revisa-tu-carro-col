import { expect, type Page } from "@playwright/test";
import { latestAuthLinkPath } from "./mailpit";

// Synthetic accounts on the LOCAL Supabase stack only (example.test).
export const PASSWORD = "Prueba-Local-2026";

export async function signUp(page: Page, email: string, password = PASSWORD) {
  await page.goto("/registro");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page.getByText("Te enviamos un correo para confirmar tu cuenta")).toBeVisible();
}

/**
 * Presses "Continuar" on the email-link page and waits for the Server Action response to finish.
 * The router shows the redirect URL as soon as the headers arrive; navigating before the body ends
 * cancels the response and the browser drops its session cookie.
 */
export async function pressContinue(page: Page) {
  const response = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/auth/confirm",
  );
  await page.getByRole("button", { name: "Continuar" }).click();
  await (await response).finished();
}

/** Opens an email link (GET only renders the confirm step) and presses "Continuar". */
export async function openAuthLink(page: Page, path: string) {
  await page.goto(path);
  await pressContinue(page);
}

export async function signUpAndConfirm(page: Page, email: string) {
  await signUp(page, email);
  await openAuthLink(page, await latestAuthLinkPath(email, "Confirma tu correo"));
  await expect(page).toHaveURL(/\/panel$/);
}

/** Opens Ajustes from the header gear (task 017f), unless already there. */
export async function openSettings(page: Page) {
  if (new URL(page.url()).pathname !== "/panel/ajustes") {
    await page.getByRole("banner").getByRole("link", { name: "Ajustes" }).click();
    await expect(page).toHaveURL(/\/panel\/ajustes$/);
  }
  await expect(page.getByRole("heading", { name: "Ajustes", level: 1 })).toBeVisible();
}

/** "Salir" lives in Ajustes → Cuenta since task 017f (Q21). */
export async function signOut(page: Page) {
  await openSettings(page);
  await page.getByRole("region", { name: "Cuenta" }).getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/ingresar$/);
}

export async function signIn(page: Page, email: string, password = PASSWORD, path = "/ingresar") {
  await page.goto(path);
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
}
