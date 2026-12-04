import { expect, type Page, test } from "@playwright/test";
import { openAuthLink, PASSWORD, pressContinue, signUpAndConfirm } from "./helpers/auth";
import { latestAuthLinkPath, uniqueEmail } from "./helpers/mailpit";
import { localSupabase } from "./helpers/supabase";

// Task 013b: GET /auth/confirm only renders a "Continuar" step, and an email link never replaces
// a session that is already open in the browser with another account's.

const SESSION_NOTICE = "No pudimos usar este enlace con tu sesión abierta. Sal y vuelve a abrir el enlace.";
const LINK_ERROR = /\/ingresar\?error=enlace$/;

/** Creates an unconfirmed account outside the browser and returns its confirmation link path. */
async function requestSignUpLink(email: string): Promise<string> {
  const { error } = await localSupabase().auth.signUp({ email, password: PASSWORD });
  expect(error).toBeNull();
  return latestAuthLinkPath(email, "Confirma tu correo");
}

/** Creates a confirmed account outside the browser (no session in the page). */
async function createConfirmedAccount(email: string) {
  const link = new URL(await requestSignUpLink(email), "http://127.0.0.1");
  const { error } = await localSupabase().auth.verifyOtp({
    type: "email",
    token_hash: link.searchParams.get("token_hash") ?? "",
  });
  expect(error).toBeNull();
}

/** Requests a recovery email outside the browser and returns its link path. */
async function requestRecoveryLink(email: string): Promise<string> {
  const { error } = await localSupabase().auth.resetPasswordForEmail(email);
  expect(error).toBeNull();
  return latestAuthLinkPath(email, "Restablece tu contraseña");
}

function header(page: Page) {
  return page.getByRole("banner");
}

async function hasSessionCookie(page: Page): Promise<boolean> {
  return (await page.context().cookies()).some((c) => /^sb-.+-auth-token$/.test(c.name));
}

/** The notice replaced the form, focus moved to "Salir", and the page stayed on /auth/confirm. */
async function expectSessionNotice(page: Page) {
  await expect(page.getByText(SESSION_NOTICE)).toBeVisible();
  await expect(page.getByRole("button", { name: "Salir" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Continuar" })).toHaveCount(0);
  await expect(page).toHaveURL(/\/auth\/confirm\?/);
}

async function expectSignedInAs(page: Page, email: string) {
  await page.goto("/panel");
  await expect(header(page)).toContainText(`Cuenta: ${email}`);
}

test("a signup link asks to continue, then signs in and shows the account (a, f)", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(msg.text());
  });
  const email = uniqueEmail("continuar");
  const link = await requestSignUpLink(email);

  const response = await page.goto(link);
  expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response?.headers()["content-security-policy"]).toContain("'nonce-");
  await expect(page.getByRole("heading", { name: "Confirmar enlace" })).toBeVisible();
  await expect(page.getByText("Toca Continuar para confirmar tu correo e ingresar.")).toBeVisible();
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
  expect(await hasSessionCookie(page)).toBe(false); // rendering did not verify the token

  await pressContinue(page);
  await expect(page).toHaveURL(/\/panel$/);
  await expect(header(page)).toContainText(`Cuenta: ${email}`);
  await expect(header(page).getByRole("button", { name: "Salir" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("opening the link page does not consume the token (b)", async ({ page }) => {
  const email = uniqueEmail("sinconsumir");
  const link = await requestSignUpLink(email);

  // A scanner-style GET without a browser, then page loads.
  expect((await page.request.get(link, { maxRedirects: 0 })).status()).toBe(200);
  await page.goto(link);
  await page.reload();
  await page.goto(link);

  await pressContinue(page);
  await expect(page).toHaveURL(/\/panel$/);
  await expect(header(page)).toContainText(email);
});

test("signed in, another account's signup link keeps the session (c)", async ({ page }) => {
  const victim = uniqueEmail("abierta");
  await signUpAndConfirm(page, victim);
  const other = uniqueEmail("ajena");
  const link = await requestSignUpLink(other);

  // The page always offers Continuar; the server decides once it knows whose link it is.
  await openAuthLink(page, link);
  await expectSessionNotice(page);
  await expectSignedInAs(page, victim);

  // Real behavior: the server had to verify the link to learn its owner, so it is used up now.
  await page.getByRole("banner").getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/ingresar$/);
  await openAuthLink(page, link);
  await expect(page).toHaveURL(LINK_ERROR);
});

test("signed in, another account's recovery link keeps the session (c)", async ({ page }) => {
  const victim = uniqueEmail("abierta-rec");
  await signUpAndConfirm(page, victim);
  const other = uniqueEmail("ajena-rec");
  await createConfirmedAccount(other);
  const link = await requestRecoveryLink(other);

  await openAuthLink(page, link);
  await expectSessionNotice(page);
  await expectSignedInAs(page, victim);

  await page.getByRole("banner").getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/ingresar$/);
  await openAuthLink(page, link);
  await expect(page).toHaveURL(LINK_ERROR); // used up by the signed-in attempt
});

test("signed in, my own recovery link goes on to the reset page (e)", async ({ page }) => {
  const email = uniqueEmail("propia-rec");
  await signUpAndConfirm(page, email);
  const link = await requestRecoveryLink(email);

  await openAuthLink(page, link);
  await expect(page).toHaveURL(/\/restablecer$/);
  await expect(page.getByRole("heading", { name: "Elige una nueva contraseña" })).toBeVisible();
  await expectSignedInAs(page, email);
});

test("signed in, an invalid token keeps the notice on the page", async ({ page }) => {
  const email = uniqueEmail("invalido");
  await signUpAndConfirm(page, email);

  await openAuthLink(page, "/auth/confirm?token_hash=manipulado&type=email&next=/panel");
  await expectSessionNotice(page);
  await expectSignedInAs(page, email);
});

test("malformed or unsupported links go straight to the safe error (d)", async ({ page }) => {
  for (const path of [
    "/auth/confirm",
    "/auth/confirm?type=email",
    "/auth/confirm?token_hash=x&type=magiclink",
    "/auth/confirm?token_hash=x&type=email_change",
    "/auth/confirm?token_hash=x&type=email&type=recovery",
    `/auth/confirm?token_hash=${"a".repeat(513)}&type=email`,
  ]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(LINK_ERROR);
  }
  await expect(page.getByText("El enlace no es válido o ya expiró")).toBeVisible();
});

test("a valid link with a dot-segment next never leaves the site (g)", async ({ page }) => {
  const email = uniqueEmail("puntos");
  const url = new URL(await requestSignUpLink(email), "http://127.0.0.1");
  url.searchParams.set("next", "/.//evil.example");

  await page.goto(`${url.pathname}${url.search}`);
  await expect(page.locator('input[name="next"]')).toHaveValue("/panel");
  await pressContinue(page);
  await expect(page).toHaveURL(/^http:\/\/127\.0\.0\.1:3100\/panel$/);
});

test("a cross-site POST of the Continuar form is rejected", async ({ page }) => {
  const email = uniqueEmail("csrf");
  const link = await requestSignUpLink(email);
  await page.goto(link);

  // Every field the browser would submit without JavaScript (React's action reference included).
  const fields = await page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Continuar" }) })
    .evaluate((form) =>
      Object.fromEntries(
        [...new FormData(form as HTMLFormElement)].map(([key, value]) => [key, String(value)] as const),
      ),
    );
  expect(Object.keys(fields).some((key) => key.startsWith("$ACTION"))).toBe(true);
  expect(fields.token_hash).toBeTruthy();

  const post = (origin: string) =>
    page.request.post(link, { multipart: fields, headers: { Origin: origin }, maxRedirects: 0 });

  const forged = await post("https://evil.example");
  expect(forged.status()).toBeGreaterThanOrEqual(400);
  expect(forged.headers()["set-cookie"] ?? "").not.toContain("auth-token=");
  expect(forged.headers().location).toBeUndefined();

  // Control: the same body from our own origin does run the action, so the rejection above was
  // the Origin check and not a malformed request. The token was not consumed by the forged POST.
  const sameOrigin = await post("http://127.0.0.1:3100");
  expect([303, 307, 308]).toContain(sameOrigin.status());
  expect(sameOrigin.headers().location).toMatch(/\/panel$/);
  expect(sameOrigin.headers()["set-cookie"] ?? "").toContain("auth-token=");
});
