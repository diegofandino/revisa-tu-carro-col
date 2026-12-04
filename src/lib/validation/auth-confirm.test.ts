import { describe, expect, it } from "bun:test";
import { confirmMode, parseConfirmParams } from "./auth-confirm";

const TOKEN = "a".repeat(56);

describe("parseConfirmParams", () => {
  it("accepts the links our templates send", () => {
    expect(parseConfirmParams({ tokenHash: TOKEN, type: "email", next: "/panel" })).toEqual({
      tokenHash: TOKEN,
      type: "email",
      next: "/panel",
    });
    expect(parseConfirmParams({ tokenHash: TOKEN, type: "recovery", next: "/restablecer" })?.next).toBe("/restablecer");
  });

  it.each(["email", "signup", "recovery"])("accepts type %s", (type) => {
    expect(parseConfirmParams({ tokenHash: TOKEN, type, next: null })?.type).toBe(type as never);
  });

  it("falls back per type when next is missing", () => {
    expect(parseConfirmParams({ tokenHash: TOKEN, type: "email", next: null })?.next).toBe("/panel");
    expect(parseConfirmParams({ tokenHash: TOKEN, type: "signup", next: undefined })?.next).toBe("/panel");
    expect(parseConfirmParams({ tokenHash: TOKEN, type: "recovery", next: "" })?.next).toBe("/restablecer");
  });

  it.each([
    ["absolute URL", "https://evil.example/x"],
    ["protocol-relative", "//evil.example"],
    ["dot segment", "/.//evil.example"],
    ["dot segment after a folder", "/a/..//evil.example"],
    ["encoded dot segment", "/%2e//evil.example"],
    ["backslash", "/\\evil.example"],
    ["array (repeated parameter)", ["/panel", "//evil.example"]],
  ])("never returns an off-origin next (%s)", (_label, next) => {
    expect(parseConfirmParams({ tokenHash: TOKEN, type: "email", next })?.next).toBe("/panel");
    expect(parseConfirmParams({ tokenHash: TOKEN, type: "recovery", next })?.next).toBe("/restablecer");
  });

  it("accepts a token hash at the length limit", () => {
    expect(parseConfirmParams({ tokenHash: "a".repeat(512), type: "email", next: null })).not.toBeNull();
  });

  it.each([
    ["missing token", undefined],
    ["null token", null],
    ["empty token", ""],
    ["too long token", "a".repeat(513)],
    ["array token", [TOKEN, TOKEN]],
    ["number token", 42],
  ])("rejects %s", (_label, tokenHash) => {
    expect(parseConfirmParams({ tokenHash, type: "email", next: "/panel" })).toBeNull();
  });

  it.each([
    ["missing type", undefined],
    ["unknown type", "magiclink"],
    ["invite type", "invite"],
    ["email change type (no template or UI)", "email_change"],
    ["sms type", "sms"],
    ["prototype key", "toString"],
    ["case variant", "EMAIL"],
    ["array type", ["email"]],
  ])("rejects %s", (_label, type) => {
    expect(parseConfirmParams({ tokenHash: TOKEN, type, next: "/panel" })).toBeNull();
  });
});

describe("confirmMode", () => {
  it("verifies into the browser session when nobody is signed in", () => {
    expect(confirmMode({ userId: null, error: false })).toBe("verify");
  });

  it("verifies apart from the cookies when a session is open (kept only for the same user)", () => {
    expect(confirmMode({ userId: "user-v", error: false })).toBe("verify-same-user");
  });

  it("fails closed when the session cannot be read", () => {
    expect(confirmMode({ userId: null, error: true })).toBe("refuse");
    expect(confirmMode({ userId: "user-v", error: true })).toBe("refuse");
  });
});
