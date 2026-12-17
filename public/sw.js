// Service worker of Revisa Tu Carro (task 017c): shows push notifications and opens the app on tap.
// No fetch handler and no cache (offline support is out of scope). Every payload field is untrusted:
// parsed defensively, bounded, and the tap only ever opens a same-origin path.
// Tested by src/components/push/service-worker.test.ts (evaluates this file with a fake scope).

const DEFAULT_TITLE = "Revisa Tu Carro";
const DEFAULT_BODY = "Tienes un aviso de mantenimiento.";
const DEFAULT_PATH = "/panel";
const DEFAULT_TAG = "revisa-tu-carro";
const ICON = "/icons/icon-192.png";
const MAX_TITLE = 80;
const MAX_BODY = 240;
const MAX_URL = 512;
const TAG_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function boundedText(value, max, fallback) {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  if (text === "") return fallback;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Absolute same-origin URL for a candidate (relative or absolute); anything else gives the default.
 * Returns the origin-checked href itself and it is never resolved again: re-resolving a normalized
 * path such as "/.//evil.example" (pathname "//evil.example") would leave the origin (review F1).
 */
function safeUrl(value) {
  const origin = self.location.origin;
  const fallback = `${origin}${DEFAULT_PATH}`;
  if (typeof value !== "string" || value === "" || value.length > MAX_URL) return fallback;
  try {
    const url = new URL(value, origin);
    return url.origin === origin ? url.href : fallback;
  } catch {
    return fallback;
  }
}

/** The push message as { title, body, url (absolute, same origin), tag }, with defaults for anything missing or malformed. */
function parsePayload(data) {
  let raw = null;
  try {
    raw = data ? data.json() : null;
  } catch {
    raw = null;
  }
  const payload = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    title: boundedText(payload.title, MAX_TITLE, DEFAULT_TITLE),
    body: boundedText(payload.body, MAX_BODY, DEFAULT_BODY),
    url: safeUrl(payload.url),
    tag: typeof payload.tag === "string" && TAG_PATTERN.test(payload.tag) ? payload.tag : DEFAULT_TAG,
  };
}

self.addEventListener("push", (event) => {
  const message = parsePayload(event.data);
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body,
      icon: ICON,
      // Same tag = a repeated push replaces the earlier notification on the device.
      tag: message.tag,
      data: { url: message.url },
    }),
  );
});

/** `target` is an absolute URL already checked by safeUrl; it is used as is. */
async function openApp(target) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of windows) {
    if (new URL(client.url).origin !== self.location.origin) continue;
    let focused;
    try {
      focused = (await client.focus()) ?? client;
    } catch {
      continue;
    }
    if (typeof focused.navigate === "function") {
      try {
        await focused.navigate(target);
      } catch {
        // Not controlled by this worker yet: the focused app window is enough.
      }
    }
    return;
  }
  await self.clients.openWindow(target);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data;
  // Re-checked here: the data could come from an older version of this worker.
  event.waitUntil(openApp(safeUrl(data && typeof data === "object" ? data.url : null)));
});
