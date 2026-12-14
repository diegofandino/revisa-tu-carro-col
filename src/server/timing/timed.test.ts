import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

mock.module("server-only", () => ({}));
const realNextServer = await import("next/server");
let afterImpl: (task: () => void) => void = () => {};
const after = mock((task: () => void) => afterImpl(task));
mock.module("next/server", () => ({ ...realNextServer, after }));
const { timed } = await import("./timed");

const saved = process.env.ENABLE_SERVER_TIMING;

describe("timed", () => {
  let tasks: (() => void)[];
  beforeEach(() => {
    tasks = [];
    afterImpl = (task) => tasks.push(task);
    after.mockClear();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.ENABLE_SERVER_TIMING;
    else process.env.ENABLE_SERVER_TIMING = saved;
  });

  it("is a no-op when disabled (test runner, no opt-in)", async () => {
    delete process.env.ENABLE_SERVER_TIMING;
    expect(await timed("auth", async () => 42)).toBe(42);
    expect(after).not.toHaveBeenCalled();
  });

  it("records the span and logs it in Server-Timing format after the response when enabled", async () => {
    process.env.ENABLE_SERVER_TIMING = "1";
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      expect(await timed("vehicles", async () => "ok")).toBe("ok");
      expect(after).toHaveBeenCalledTimes(1);
      expect(info).not.toHaveBeenCalled();
      for (const task of tasks) task();
      expect(info).toHaveBeenCalledTimes(1);
      expect(String(info.mock.calls[0][0])).toMatch(/^\[server-timing\] vehicles;dur=\d+\.\d, total;dur=\d+\.\d$/);
    } finally {
      info.mockRestore();
    }
  });

  it("records the span even when the measured work fails, and rethrows", async () => {
    process.env.ENABLE_SERVER_TIMING = "1";
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      await expect(
        timed("due", async () => {
          throw new Error("db down");
        }),
      ).rejects.toThrow("db down");
      for (const task of tasks) task();
      expect(String(info.mock.calls[0][0])).toContain("due;dur=");
    } finally {
      info.mockRestore();
    }
  });

  it("keeps working outside a request scope, where after() throws", async () => {
    process.env.ENABLE_SERVER_TIMING = "1";
    afterImpl = () => {
      throw new Error("after() was called outside a request scope");
    };
    expect(await timed("auth", async () => "still fine")).toBe("still fine");
    expect(after).toHaveBeenCalledTimes(1);
  });
});
