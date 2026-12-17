import { afterEach, describe, expect, it } from "bun:test";
import { FIRST_RUN_SHOWN_KEY, FIRST_RUN_SNOOZE_KEY, FIRST_RUN_SNOOZE_MS } from "./constants/first-run";
import {
  type FirstRunFacts,
  isSnoozed,
  type KeyValueStore,
  markShownThisSession,
  readSnooze,
  resetFirstRunMemoryForTests,
  shouldShowFirstRun,
  wasShownThisSession,
  writeSnooze,
} from "./first-run";

const NOW = Date.UTC(2026, 11, 17, 14, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

const showable: FirstRunFacts = {
  standalone: true,
  supported: true,
  vapidConfigured: true,
  permission: "default",
  hasSubscription: false,
  snoozedAt: null,
  shownThisSession: false,
  now: NOW,
};

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? (data[key] as string) : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

const throwing: KeyValueStore = {
  getItem: () => {
    throw new DOMException("blocked", "SecurityError");
  },
  setItem: () => {
    throw new DOMException("full", "QuotaExceededError");
  },
};

afterEach(() => resetFirstRunMemoryForTests());

describe("shouldShowFirstRun", () => {
  it("shows when every condition holds", () => {
    expect(shouldShowFirstRun(showable)).toBe(true);
  });

  it.each<[string, Partial<FirstRunFacts>]>([
    ["browser tab, not the installed app", { standalone: false }],
    ["no Web Push in this browser", { supported: false }],
    ["server without VAPID config", { vapidConfigured: false }],
    ["permission already granted", { permission: "granted" }],
    ["permission denied", { permission: "denied" }],
    ["permission unknown", { permission: null }],
    ["this browser already has a subscription", { hasSubscription: true }],
    ["already shown in this session", { shownThisSession: true }],
    ["snoozed yesterday", { snoozedAt: NOW - DAY }],
  ])("hidden: %s", (_label, change) => {
    expect(shouldShowFirstRun({ ...showable, ...change })).toBe(false);
  });
});

describe("isSnoozed (30 days, Q20)", () => {
  it("no snooze stored", () => {
    expect(isSnoozed(null, NOW)).toBe(false);
  });

  it("just snoozed", () => {
    expect(isSnoozed(NOW, NOW)).toBe(true);
  });

  it("one millisecond before 30 days: still snoozed", () => {
    expect(isSnoozed(NOW - FIRST_RUN_SNOOZE_MS + 1, NOW)).toBe(true);
  });

  it("exactly 30 days: shown again", () => {
    expect(FIRST_RUN_SNOOZE_MS).toBe(30 * DAY);
    expect(isSnoozed(NOW - FIRST_RUN_SNOOZE_MS, NOW)).toBe(false);
    expect(shouldShowFirstRun({ ...showable, snoozedAt: NOW - FIRST_RUN_SNOOZE_MS })).toBe(true);
  });

  it("a timestamp in the future (clock changed, tampered) is ignored, never an endless snooze", () => {
    expect(isSnoozed(NOW + DAY, NOW)).toBe(false);
  });
});

describe("snooze storage", () => {
  it("writes only a timestamp and reads it back", () => {
    const store = memoryStore();
    expect(writeSnooze(() => store, NOW)).toBe(true);
    expect(store.data).toEqual({ [FIRST_RUN_SNOOZE_KEY]: String(NOW) });
    expect(readSnooze(() => store)).toBe(NOW);
  });

  it("nothing stored reads as not snoozed", () => {
    expect(readSnooze(() => memoryStore())).toBeNull();
  });

  it.each(["", "abc", "-5", "0", "1.5", "1e12", " 123", "99999999999999999999", "NaN"])(
    "corrupt value %p reads as not snoozed",
    (raw) => {
      expect(readSnooze(() => memoryStore({ [FIRST_RUN_SNOOZE_KEY]: raw }))).toBeNull();
    },
  );

  it("blocked storage: reading and writing never throw", () => {
    expect(readSnooze(() => throwing)).toBeNull();
    expect(writeSnooze(() => throwing, NOW)).toBe(false);
  });

  it("the storage getter itself throwing (Safari private mode, disabled storage) is tolerated", () => {
    const denied = () => {
      throw new DOMException("denied", "SecurityError");
    };
    expect(readSnooze(denied)).toBeNull();
    expect(writeSnooze(denied, NOW)).toBe(false);
    expect(wasShownThisSession(denied)).toBe(false);
    expect(() => markShownThisSession(denied)).not.toThrow();
  });

  it("missing storage (undefined) is tolerated", () => {
    expect(readSnooze(() => undefined)).toBeNull();
    expect(writeSnooze(() => null, NOW)).toBe(false);
  });
});

describe("once per session", () => {
  it("not shown yet in a fresh session", () => {
    expect(wasShownThisSession(() => memoryStore())).toBe(false);
  });

  it("marked in sessionStorage", () => {
    const store = memoryStore();
    markShownThisSession(() => store);
    expect(store.data[FIRST_RUN_SHOWN_KEY]).toBe("1");
    resetFirstRunMemoryForTests();
    expect(wasShownThisSession(() => store)).toBe(true);
  });

  it("blocked storage: the in-memory flag still prevents a second showing", () => {
    expect(wasShownThisSession(() => throwing)).toBe(false);
    markShownThisSession(() => throwing);
    expect(wasShownThisSession(() => throwing)).toBe(true);
  });
});
