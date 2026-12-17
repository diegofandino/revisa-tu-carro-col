import { expect, type Locator, type Page, test } from "@playwright/test";
import { signUpAndConfirm } from "./helpers/auth";
import { uniqueEmail } from "./helpers/mailpit";
import { addVehicle, vehicleTab } from "./helpers/vehicles";

/**
 * Task 015c: loading skeletons. A slow server is simulated in the browser only: client navigations
 * (RSC requests that are not prefetches) are held back before reaching the server. Nothing in the
 * app is slowed down or changed for tests. Prefetches are let through, as in production, so the
 * prefetched loading state can show while the page itself is still on its way.
 */

const DELAY_MS = 1500;
const DIR = "e2e-screenshots/skeletons";

/**
 * Paths whose full (non-segment) prefetch has completed in the current document. A hard load starts
 * a new router cache, so the set is cleared when a new document is requested.
 */
function trackPrefetches(page: Page): Set<string> {
  const done = new Set<string>();
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) done.clear();
  });
  page.on("requestfinished", (request) => {
    const headers = request.headers();
    if (headers["next-router-prefetch"] === "1" && !headers["next-router-segment-prefetch"]) {
      done.add(new URL(request.url()).pathname);
    }
  });
  return done;
}

/** Holds every client navigation for DELAY_MS (browser side only). */
async function slowNavigations(page: Page) {
  await page.route("**/*", async (route) => {
    const headers = route.request().headers();
    if (headers.rsc === "1" && !headers["next-router-prefetch"]) {
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
    }
    // The page may have moved on (or closed) while the request was held: nothing left to continue.
    await route.continue().catch(() => undefined);
  });
}

/**
 * WebKit reports an RSC fetch aborted by a newer navigation as a page error "… _rsc=… due to access
 * control checks." That is the router cancelling a held request, not an app error; anything else counts.
 */
function isAbortedRscFetch(message: string): boolean {
  return /[?&]_rsc=/.test(message) && message.includes("access control checks");
}

/** Clicks a link once its route is prefetched (the loading state comes from the prefetch). */
async function navigate(prefetched: Set<string>, link: Locator) {
  const href = await link.getAttribute("href");
  if (!href) throw new Error("link without href");
  const path = new URL(href, "http://x").pathname;
  await expect.poll(() => prefetched.has(path), { message: `prefetch of ${path}` }).toBe(true);
  await link.click();
}

const skeleton = (page: Page, name: string) => page.locator(`.skeleton[data-skeleton="${name}"]`);
/** The loading views' visually hidden status (pages may have their own visible status regions, 017c/017f). */
const loadingStatus = (page: Page) => page.locator('[role="status"].visually-hidden');

/** Skeleton + one "Cargando…" status while loading, then the content replaces both. */
async function expectSkeletonThenContent(page: Page, name: string, content: Locator) {
  const view = skeleton(page, name);
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute("aria-hidden", "true");
  await expect(view).toHaveAttribute("aria-busy", "true");
  await expect(view).toHaveAttribute("inert", "");
  // Polite status outside the hidden placeholders; a repeat ends in a no-break space.
  await expect(page.getByRole("status")).toHaveText(/^Cargando… ?$/);
  await expect(content).toBeVisible();
  await expect(page.locator(".skeleton")).toHaveCount(0);
  await expect(loadingStatus(page)).toHaveCount(0);
}

const h1 = (page: Page, name: string) => page.getByRole("heading", { name, exact: true, level: 1 });

async function setUp(page: Page, prefix: string) {
  // CSP (nonce) violations and page errors, collected on every document of the test.
  await page.addInitScript(() => {
    const w = window as unknown as { __cspViolations: string[] };
    w.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__cspViolations.push(e.violatedDirective));
  });
  const prefetched = trackPrefetches(page);
  await signUpAndConfirm(page, uniqueEmail(prefix));
  await addVehicle(page, { alias: "Carro", km: "1000" });
  await expect(h1(page, "Carro")).toBeVisible();
  await page.goto("/panel");
  await slowNavigations(page);
  return prefetched;
}

test("S1: every listed route shows its skeleton while loading, then the content", async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (!isAbortedRscFetch(error.message)) errors.push(error.message);
  });
  const prefetched = await setUp(page, "esqueleto");

  // A hard load streams the fallback in the HTML first, then the page and a nonce-tagged script
  // that swaps it in. The raw document (same session) shows the order; in the browser the content wins.
  const html = await (await page.request.get("/panel/vehiculos/archivados")).text();
  const fallbackAt = html.indexOf('data-skeleton="archived"');
  expect(fallbackAt, "fallback streamed in the HTML").toBeGreaterThan(-1);
  expect(html.indexOf("Vehículos archivados</h1>")).toBeGreaterThan(fallbackAt);
  await page.goto("/panel/vehiculos/archivados");
  await expect(h1(page, "Vehículos archivados")).toBeVisible();
  await expect(page.locator(".skeleton")).toHaveCount(0);
  await page.goto("/panel");

  // Dashboard → vehicle: the vehicle frame (back link + tabs) is real at once, Resumen is a skeleton.
  await navigate(prefetched, page.getByRole("link", { name: "Carro", exact: true }));
  await expect(skeleton(page, "vehicle-summary")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Secciones del vehículo" })).toBeVisible();
  await expect(vehicleTab(page, "Resumen")).toHaveAttribute("aria-current", "page");
  await expectSkeletonThenContent(page, "vehicle-summary", h1(page, "Carro"));

  const tabs = [
    { tab: "Lecturas", shape: "vehicle-section-form-first", heading: "Lecturas de Carro" },
    { tab: "Mantenimientos", shape: "vehicle-section-list-first", heading: "Mantenimientos de Carro" },
    { tab: "Servicios", shape: "vehicle-section-form-first", heading: "Servicios de Carro" },
    { tab: "Resumen", shape: "vehicle-summary", heading: "Carro" },
  ] as const;
  for (const { tab, shape, heading } of tabs) {
    await navigate(prefetched, vehicleTab(page, tab));
    // The current tab is marked while its section is still loading.
    await expect(vehicleTab(page, tab)).toHaveAttribute("aria-current", "page");
    await expectSkeletonThenContent(page, shape, h1(page, heading));
  }

  await navigate(prefetched, page.getByRole("link", { name: "← Mis vehículos" }));
  await expectSkeletonThenContent(page, "dashboard", h1(page, "Mis vehículos"));

  await navigate(prefetched, page.getByRole("link", { name: "Ver vehículos archivados" }));
  await expectSkeletonThenContent(page, "archived", h1(page, "Vehículos archivados"));

  // Task 017f: the header gear → Ajustes.
  await navigate(prefetched, page.getByRole("banner").getByRole("link", { name: "Ajustes" }));
  await expectSkeletonThenContent(page, "settings", h1(page, "Ajustes"));

  // Skeleton styles live in the stylesheet: nothing inline for the nonce-based CSP to block.
  expect(await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)).toEqual([]);
  expect(errors).toEqual([]);
});

/** Computed animation of the first text bar of the visible skeleton. */
function barAnimation(page: Page) {
  return page
    .locator(".skeleton p:empty")
    .first()
    .evaluate((el) => getComputedStyle(el).animationName);
}

test("S2: the pulse runs only without reduced motion", async ({ page }) => {
  const prefetched = await setUp(page, "esqueleto-movimiento");
  await navigate(prefetched, page.getByRole("link", { name: "Carro", exact: true }));
  await expectSkeletonThenContent(page, "vehicle-summary", h1(page, "Carro"));

  await page.emulateMedia({ reducedMotion: "reduce" });
  await navigate(prefetched, vehicleTab(page, "Lecturas"));
  await expect(skeleton(page, "vehicle-section-form-first")).toBeVisible();
  expect(await barAnimation(page)).toBe("none");
  await expect(h1(page, "Lecturas de Carro")).toBeVisible();

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await navigate(prefetched, vehicleTab(page, "Servicios"));
  await expect(skeleton(page, "vehicle-section-form-first")).toBeVisible();
  expect(await barAnimation(page)).toBe("skeleton-pulse");
  await expect(h1(page, "Servicios de Carro")).toBeVisible();
});

interface Box {
  top: number;
  height: number;
}

async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  if (!b) throw new Error("element not rendered");
  return { top: Math.round(b.y), height: Math.round(b.height) };
}

/**
 * Layout-shift sum where the browser reports it (the Layout Instability API is not in WebKit, so
 * there it returns null and the geometry checks below are the measurement).
 */
async function startLayoutShiftObserver(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __cls?: number };
    if (!PerformanceObserver.supportedEntryTypes.includes("layout-shift")) return false;
    w.__cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
        if (!entry.hadRecentInput) w.__cls = (w.__cls ?? 0) + entry.value;
      }
    }).observe({ type: "layout-shift" });
    return true;
  });
}

test("S3: no layout shift when the content replaces the skeleton", async ({ page }) => {
  const prefetched = await setUp(page, "esqueleto-cls");
  const supported = await startLayoutShiftObserver(page);
  test.info().annotations.push({
    type: "layout-shift",
    description: supported ? "PerformanceObserver layout-shift" : "not supported by this browser: geometry only",
  });

  // Dashboard → Resumen: frame and hero keep their place and size.
  await navigate(prefetched, page.getByRole("link", { name: "Carro", exact: true }));
  await expect(skeleton(page, "vehicle-summary")).toBeVisible();
  const tabsBefore = await box(page.getByRole("navigation", { name: "Secciones del vehículo" }));
  const backBefore = await box(page.getByRole("link", { name: "← Mis vehículos" }));
  const heroBefore = await box(page.locator(".skeleton .vehicle-hero"));
  await expect(h1(page, "Carro")).toBeVisible();
  expect(await box(page.getByRole("navigation", { name: "Secciones del vehículo" }))).toEqual(tabsBefore);
  expect(await box(page.getByRole("link", { name: "← Mis vehículos" }))).toEqual(backBefore);
  const hero = await box(page.locator(".vehicle-hero"));
  expect(hero.top).toBe(heroBefore.top);
  expect(Math.abs(hero.height - heroBefore.height)).toBeLessThanOrEqual(4);

  // Resumen → dashboard: the heading row starts where the skeleton's did. The line under it depends
  // on the data (summary, plan-limit notice, both or none), so the first card may move by about one
  // text block: bounded here, not zero.
  await navigate(prefetched, page.getByRole("link", { name: "← Mis vehículos" }));
  await expect(skeleton(page, "dashboard")).toBeVisible();
  const headingBefore = await box(page.locator(".skeleton .panel-heading"));
  const cardBefore = await box(page.locator(".skeleton .vehicle-card").first());
  await expect(h1(page, "Mis vehículos")).toBeVisible();
  expect((await box(page.locator(".panel-heading"))).top).toBe(headingBefore.top);
  const cardTop = (await box(page.locator(".vehicle-card").first())).top;
  expect(Math.abs(cardTop - cardBefore.top)).toBeLessThanOrEqual(48);

  if (supported) {
    const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    expect(cls).toBeLessThan(0.1);
  }
});

test("S4: skeletons fit 320, 375 and 430 px and desktop without sideways scroll", async ({ page }) => {
  test.setTimeout(120_000);
  const prefetched = await setUp(page, "esqueleto-anchos");
  await navigate(prefetched, page.getByRole("link", { name: "Carro", exact: true }));
  await expect(h1(page, "Carro")).toBeVisible();

  for (const width of [320, 375, 430, 1280]) {
    await page.setViewportSize({ width, height: width < 1000 ? 740 : 800 });
    for (const { tab, shape, heading } of [
      { tab: "Mantenimientos", shape: "vehicle-section-list-first", heading: "Mantenimientos de Carro" },
      { tab: "Resumen", shape: "vehicle-summary", heading: "Carro" },
    ] as const) {
      await navigate(prefetched, vehicleTab(page, tab));
      await expect(skeleton(page, shape)).toBeVisible();
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth, `${shape} skeleton at ${width} px scrolls sideways`).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `${DIR}/${width}-${shape}.png`, fullPage: true });
      await expect(h1(page, heading)).toBeVisible();
    }
  }
});
