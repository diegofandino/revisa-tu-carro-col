import { describe, expect, it } from "bun:test";
import { safeNextPath } from "./safe-redirect";

describe("safeNextPath", () => {
  it("keeps same-origin paths with query and hash", () => {
    expect(safeNextPath("/panel")).toBe("/panel");
    expect(safeNextPath("/panel/vehiculos?tab=historial#x")).toBe("/panel/vehiculos?tab=historial#x");
  });

  it.each([
    ["absolute URL", "https://evil.example/panel"],
    ["protocol-relative URL", "//evil.example"],
    ["backslash trick", "/\\evil.example"],
    ["javascript URL", "javascript:alert(1)"],
    ["relative path", "panel"],
    ["tab trick", "/\t/evil.example"],
    ["newline", "/panel\n"],
    ["empty", ""],
  ])("rejects %s", (_label, value) => {
    expect(safeNextPath(value)).toBe("/panel");
  });

  it.each([
    ["dot segment before a double slash", "/.//evil.example"],
    ["parent segment before a double slash", "/a/..//evil.example"],
    ["encoded dot segment", "/%2e//evil.example"],
    ["encoded parent segment with query and hash", "/%2E%2E//evil.example/x?y#z"],
  ])("rejects %s that normalizes to a protocol-relative URL", (_label, value) => {
    expect(safeNextPath(value)).toBe("/panel");
  });

  it.each([
    ["query after a dot segment", "/.?//x", "/?//x"],
    ["path parameter before a double slash", "/;//x", "/;//x"],
    ["double slash inside the path", "/panel/vehiculos//x", "/panel/vehiculos//x"],
    ["encoded slash stays encoded", "/%2f/evil.example", "/%2f/evil.example"],
    ["encoded backslash stays encoded", "/%5c/evil.example", "/%5c/evil.example"],
    ["fullwidth dot is not a dot segment", "/\uff0e//evil.example", "/%EF%BC%8E//evil.example"],
  ])("keeps same-origin result for %s", (_label, value, expected) => {
    expect(safeNextPath(value)).toBe(expected);
  });

  it("rejects non-strings and overly long values", () => {
    expect(safeNextPath(null)).toBe("/panel");
    expect(safeNextPath(42)).toBe("/panel");
    expect(safeNextPath(`/${"a".repeat(600)}`)).toBe("/panel");
  });

  it("normalizes dot segments without leaving the origin", () => {
    expect(safeNextPath("/a/../../panel")).toBe("/panel");
  });

  it("uses the provided fallback", () => {
    expect(safeNextPath("https://evil.example", "/ingresar")).toBe("/ingresar");
  });
});
