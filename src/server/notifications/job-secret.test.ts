import { describe, expect, it, mock } from "bun:test";

mock.module("server-only", () => ({}));
const { notificationsJobSecret } = await import("./job-secret");

const FAKE = "fake-test-only-job-secret-not-real-000000";

describe("notificationsJobSecret", () => {
  it("returns the configured value", () => {
    expect(notificationsJobSecret({ NOTIFICATIONS_JOB_SECRET: FAKE })).toBe(FAKE);
  });

  it("is null when missing, empty or outside the database bounds (32–256)", () => {
    expect(notificationsJobSecret({})).toBeNull();
    expect(notificationsJobSecret({ NOTIFICATIONS_JOB_SECRET: "" })).toBeNull();
    expect(notificationsJobSecret({ NOTIFICATIONS_JOB_SECRET: "x".repeat(31) })).toBeNull();
    expect(notificationsJobSecret({ NOTIFICATIONS_JOB_SECRET: "x".repeat(32) })).toBe("x".repeat(32));
    expect(notificationsJobSecret({ NOTIFICATIONS_JOB_SECRET: "x".repeat(256) })).toBe("x".repeat(256));
    expect(notificationsJobSecret({ NOTIFICATIONS_JOB_SECRET: "x".repeat(257) })).toBeNull();
  });

  it("reads process.env by default", () => {
    const previous = process.env.NOTIFICATIONS_JOB_SECRET;
    process.env.NOTIFICATIONS_JOB_SECRET = FAKE;
    try {
      expect(notificationsJobSecret()).toBe(FAKE);
    } finally {
      if (previous === undefined) delete process.env.NOTIFICATIONS_JOB_SECRET;
      else process.env.NOTIFICATIONS_JOB_SECRET = previous;
    }
  });
});
