import { beforeEach, describe, expect, it, mock } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Runs the real public/sw.js (a classic worker script, no build step) against a fake
 * ServiceWorkerGlobalScope, so the shipped file itself is what gets tested.
 */
const source = readFileSync(join(import.meta.dir, "../../../public/sw.js"), "utf8");
const ORIGIN = "https://app.example.test";

type Listener = (event: unknown) => void;

interface FakeClient {
  url: string;
  focus: ReturnType<typeof mock>;
  navigate?: ReturnType<typeof mock>;
}

function load(windows: FakeClient[] = []) {
  const listeners = new Map<string, Listener>();
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    registration: { showNotification: mock(async (_title: string, _options: unknown) => {}) },
    clients: {
      matchAll: mock(async (_options: unknown) => windows),
      openWindow: mock(async (_url: string) => null),
    },
  };
  const helpers = new Function("self", `${source}\nreturn { parsePayload, safeUrl };`)(scope) as {
    parsePayload: (data: unknown) => { title: string; body: string; url: string; tag: string };
    safeUrl: (value: unknown) => string;
  };
  const dispatch = async (type: string, event: object) => {
    let pending: Promise<unknown> = Promise.resolve();
    listeners.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
  };
  return { scope, helpers, listeners, dispatch };
}

const json = (value: unknown) => ({ json: () => value });

describe("service worker: registration surface", () => {
  it("listens to push and notificationclick only (no fetch handler, no cache)", () => {
    const { listeners } = load();
    expect([...listeners.keys()].sort()).toEqual(["notificationclick", "push"]);
    expect(source).not.toMatch(/caches\.|addEventListener\("fetch"|importScripts|eval\(/);
  });
});

describe("service worker: parsePayload", () => {
  const { helpers } = load();

  it("reads a well-formed payload", () => {
    expect(
      helpers.parsePayload(
        json({ title: "Carro", body: "Cambio de aceite pronto", url: "/panel/vehiculos/x", tag: "abc_1" }),
      ),
    ).toEqual({ title: "Carro", body: "Cambio de aceite pronto", url: `${ORIGIN}/panel/vehiculos/x`, tag: "abc_1" });
  });

  it.each([
    ["no data", null],
    ["invalid JSON", { json: () => JSON.parse("{not json") }],
    ["a string", json("hola")],
    ["an array", json([1, 2])],
    ["null JSON", json(null)],
    ["wrong types", json({ title: 1, body: {}, url: 5, tag: ["x"] })],
    ["blank strings", json({ title: "   ", body: "", url: "", tag: "" })],
  ])("falls back to defaults for %s", (_label, data) => {
    expect(helpers.parsePayload(data)).toEqual({
      title: "Revisa Tu Carro",
      body: "Tienes un aviso de mantenimiento.",
      url: `${ORIGIN}/panel`,
      tag: "revisa-tu-carro",
    });
  });

  it("bounds long text", () => {
    const parsed = helpers.parsePayload(json({ title: "t".repeat(500), body: "b".repeat(5000) }));
    expect(parsed.title).toHaveLength(80);
    expect(parsed.title.endsWith("…")).toBe(true);
    expect(parsed.body).toHaveLength(240);
  });

  it("rejects tags outside [A-Za-z0-9_-]{1,64}", () => {
    expect(helpers.parsePayload(json({ tag: "a b" })).tag).toBe("revisa-tu-carro");
    expect(helpers.parsePayload(json({ tag: "x".repeat(65) })).tag).toBe("revisa-tu-carro");
    expect(helpers.parsePayload(json({ tag: "x".repeat(64) })).tag).toBe("x".repeat(64));
  });
});

describe("service worker: safeUrl (same origin only, absolute, never re-resolved)", () => {
  const { helpers } = load();

  it.each([
    ["/panel", `${ORIGIN}/panel`],
    ["/panel/vehiculos/1?tab=x#y", `${ORIGIN}/panel/vehiculos/1?tab=x#y`],
    [`${ORIGIN}/panel/vehiculos`, `${ORIGIN}/panel/vehiculos`],
    ["panel", `${ORIGIN}/panel`],
  ])("keeps %s", (input, expected) => {
    expect(helpers.safeUrl(input)).toBe(expected);
  });

  it.each([
    "https://evil.example/phish",
    "//evil.example/phish",
    "javascript:alert(1)",
    "data:text/html,hi",
    "http://app.example.test/panel",
    "https://app.example.test.evil.example/",
    `/${"a".repeat(600)}`,
    "",
    null,
    42,
  ])("replaces %p with the app's /panel", (input) => {
    expect(helpers.safeUrl(input)).toBe(`${ORIGIN}/panel`);
  });

  // Review F1: these normalize to the path "//evil.example"; re-resolving that path would leave the
  // origin. The result must stay on the app's origin.
  it.each(["/.//evil.example", "/..//evil.example", "/%2e//evil.example", "/a/..//evil.example"])(
    "%s stays on the app's origin",
    (input) => {
      const url = new URL(helpers.safeUrl(input));
      expect(url.origin).toBe(ORIGIN);
      expect(helpers.safeUrl(input).startsWith(`${ORIGIN}/`)).toBe(true);
    },
  );
});

describe("service worker: push event", () => {
  it("shows the notification with a fixed icon, the tag and the safe url", async () => {
    const { scope, dispatch } = load();
    await dispatch("push", { data: json({ title: "Aviso", body: "Texto", url: "https://evil.example/", tag: "t1" }) });
    expect(scope.registration.showNotification).toHaveBeenCalledWith("Aviso", {
      body: "Texto",
      icon: "/icons/icon-192.png",
      tag: "t1",
      data: { url: `${ORIGIN}/panel` },
    });
  });

  it("still shows a notification for a malformed push (userVisibleOnly contract)", async () => {
    const { scope, dispatch } = load();
    await dispatch("push", { data: { json: () => JSON.parse("x") } });
    expect(scope.registration.showNotification).toHaveBeenCalledTimes(1);
  });
});

describe("service worker: notificationclick", () => {
  let close: ReturnType<typeof mock>;
  beforeEach(() => {
    close = mock(() => {});
  });
  const click = (data: unknown) => ({ notification: { close, data } });

  it("opens a new window on the same-origin path when the app is not open", async () => {
    const { scope, dispatch } = load();
    await dispatch("notificationclick", click({ url: "/panel/vehiculos" }));
    expect(close).toHaveBeenCalled();
    expect(scope.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/panel/vehiculos`);
  });

  it("never opens another origin, even if the stored data was tampered with", async () => {
    const { scope, dispatch } = load();
    await dispatch("notificationclick", click({ url: "https://evil.example/" }));
    expect(scope.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/panel`);
    await dispatch("notificationclick", click(null));
    expect(scope.clients.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/panel`);
  });

  it("a normalizing path (/.//evil.example) opens the app's origin, never evil.example (F1)", async () => {
    const { scope, dispatch } = load();
    await dispatch("notificationclick", click({ url: "/.//evil.example" }));
    const opened = new URL(String(scope.clients.openWindow.mock.calls[0]?.[0]));
    expect(opened.origin).toBe(ORIGIN);
    expect(opened.hostname).toBe("app.example.test");
  });

  it("focuses and navigates an open app window instead of opening another", async () => {
    const navigate = mock(async () => null);
    const app: FakeClient = { url: `${ORIGIN}/panel`, focus: mock(async () => ({ navigate })) };
    const { scope, dispatch } = load([app]);
    await dispatch("notificationclick", click({ url: "/panel/vehiculos" }));
    expect(app.focus).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/panel/vehiculos`);
    expect(scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it("a failing navigate still leaves the focused window (no new one)", async () => {
    const app: FakeClient = {
      url: `${ORIGIN}/panel`,
      focus: mock(async () => ({ navigate: mock(async () => Promise.reject(new Error("uncontrolled"))) })),
    };
    const { scope, dispatch } = load([app]);
    await dispatch("notificationclick", click({ url: "/panel" }));
    expect(scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it("skips windows of other origins and ones that cannot be focused", async () => {
    const other: FakeClient = { url: "https://evil.example/", focus: mock(async () => ({})) };
    const stuck: FakeClient = { url: `${ORIGIN}/panel`, focus: mock(async () => Promise.reject(new Error("no"))) };
    const { scope, dispatch } = load([other, stuck]);
    await dispatch("notificationclick", click({ url: "/panel" }));
    expect(other.focus).not.toHaveBeenCalled();
    expect(scope.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/panel`);
  });

  it("a focus() that resolves to null falls back to the client itself", async () => {
    const navigate = mock(async () => null);
    const app = { url: `${ORIGIN}/panel`, focus: mock(async () => null), navigate };
    const { scope, dispatch } = load([app]);
    await dispatch("notificationclick", click({ url: "/panel/vehiculos" }));
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/panel/vehiculos`);
    expect(scope.clients.openWindow).not.toHaveBeenCalled();
  });
});
