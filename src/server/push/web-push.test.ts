import { beforeEach, describe, expect, it, mock } from "bun:test";

mock.module("server-only", () => ({}));

/** web-push mocked at its boundary: no network, no real keys. */
class FakeWebPushError extends Error {
  constructor(
    public statusCode: number,
    public endpoint = "https://web.push.apple.com/secret-capability",
    public body = "provider body",
  ) {
    super("Received unexpected response code");
  }
}
let next: () => Promise<unknown> = async () => ({ statusCode: 201 });
const calls: unknown[][] = [];
mock.module("web-push", () => ({
  WebPushError: FakeWebPushError,
  sendNotification: (...args: unknown[]) => {
    calls.push(args);
    return next();
  },
}));

const { classifyPushError, sendPush } = await import("./web-push");

const target = { endpoint: "https://web.push.apple.com/fake", keys: { p256dh: "p", auth: "a" } };
const payload = { title: "T", body: "B", url: "/panel", tag: "x" };
const vapid = { subject: "mailto:no-reply@example.test", publicKey: "pub", privateKey: "priv" };

describe("classifyPushError", () => {
  it.each([404, 410])("%i means the subscription is gone", (status) => {
    expect(classifyPushError(new FakeWebPushError(status))).toEqual({ status: "gone" });
  });

  it.each([
    [400, "http_400"],
    [413, "http_413"],
    [429, "http_429"],
    [503, "http_503"],
  ])("%i is a failure with a short code", (status, code) => {
    expect(classifyPushError(new FakeWebPushError(status))).toEqual({ status: "failed", code });
  });

  it("never leaks the endpoint, body or message into the code", () => {
    const outcome = classifyPushError(new FakeWebPushError(500));
    expect(JSON.stringify(outcome)).not.toMatch(/apple|capability|provider|unexpected/);
  });

  it("odd status, timeouts and unknown errors", () => {
    expect(classifyPushError(new FakeWebPushError(Number.NaN))).toEqual({ status: "failed", code: "http_unknown" });
    expect(classifyPushError(new Error("Socket timeout"))).toEqual({ status: "failed", code: "timeout" });
    expect(classifyPushError(new Error("ECONNRESET"))).toEqual({ status: "failed", code: "send_error" });
    expect(classifyPushError("weird")).toEqual({ status: "failed", code: "send_error" });
  });
});

describe("sendPush", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("sends the JSON payload with VAPID details, TTL, urgency and a timeout", async () => {
    next = async () => ({ statusCode: 201 });
    expect(await sendPush(target, payload, vapid)).toEqual({ status: "sent" });
    expect(calls).toHaveLength(1);
    const [sub, body, options] = calls[0] as [unknown, string, Record<string, unknown>];
    expect(sub).toEqual(target);
    expect(JSON.parse(body)).toEqual(payload);
    expect(options).toEqual({ vapidDetails: vapid, TTL: 3600, urgency: "normal", timeout: 10_000 });
  });

  it("accepts a TTL and a Topic for the daily job (017d)", async () => {
    next = async () => ({ statusCode: 201 });
    expect(await sendPush(target, payload, vapid, { ttlSeconds: 86_400, topic: "abc_DEF-123" })).toEqual({
      status: "sent",
    });
    const [, , options] = calls[0] as [unknown, string, Record<string, unknown>];
    expect(options).toEqual({
      vapidDetails: vapid,
      TTL: 86_400,
      urgency: "normal",
      timeout: 10_000,
      topic: "abc_DEF-123",
    });
  });

  it("maps a 410 to gone and other errors to failed", async () => {
    next = async () => Promise.reject(new FakeWebPushError(410));
    expect(await sendPush(target, payload, vapid)).toEqual({ status: "gone" });
    next = async () => Promise.reject(new FakeWebPushError(500));
    expect(await sendPush(target, payload, vapid)).toEqual({ status: "failed", code: "http_500" });
  });
});
