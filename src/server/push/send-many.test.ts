import { describe, expect, it, mock } from "bun:test";
import type { PushSendOutcome } from "./web-push";

mock.module("server-only", () => ({}));
const { sendToDevices } = await import("./send-many");

const vapid = { subject: "mailto:no-reply@example.test", publicKey: "pub", privateKey: "priv" };
const payload = { title: "T", body: "B", url: "/panel", tag: "t" };
const device = (endpoint: string) => ({ endpoint, keys: { p256dh: "p", auth: "a" } });

describe("sendToDevices", () => {
  it("passes options through and keeps the order of the targets", async () => {
    const send = mock(async (t: { endpoint: string }) =>
      t.endpoint.includes("one") ? ({ status: "sent" } as PushSendOutcome) : ({ status: "gone" } as PushSendOutcome),
    );
    const outcomes = await sendToDevices(
      [device("https://web.push.apple.com/one"), device("https://fcm.googleapis.com/two")],
      payload,
      vapid,
      send,
      1_000,
      { ttlSeconds: 10, topic: "t" },
    );
    expect(outcomes).toEqual([{ status: "sent" }, { status: "gone" }]);
    expect(send.mock.calls.map((c) => (c as unknown[])[3])).toEqual([
      { ttlSeconds: 10, topic: "t" },
      { ttlSeconds: 10, topic: "t" },
    ]);
  });

  it("never contacts a host outside the allowlist and cuts slow devices at the deadline", async () => {
    const send = mock(() => new Promise<PushSendOutcome>(() => {}));
    const outcomes = await sendToDevices(
      [device("http://localhost:8080/x"), device("https://web.push.apple.com/slow")],
      payload,
      vapid,
      send,
      10,
    );
    expect(outcomes).toEqual([
      { status: "failed", code: "invalid_endpoint" },
      { status: "failed", code: "deadline" },
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a negative deadline resolves at once", async () => {
    const send = mock(() => new Promise<PushSendOutcome>(() => {}));
    expect(await sendToDevices([device("https://web.push.apple.com/a")], payload, vapid, send, -5)).toEqual([
      { status: "failed", code: "deadline" },
    ]);
  });
});
