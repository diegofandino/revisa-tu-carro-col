import { describe, expect, it } from "bun:test";
import { contrastRatio, relativeLuminance } from "./contrast";

describe("relativeLuminance", () => {
  it("is 0 for black and 1 for white, with short hex accepted", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#fff")).toBe(1);
    expect(relativeLuminance("#FFFFFF")).toBe(1);
  });

  it("rejects anything that is not a hex color", () => {
    expect(() => relativeLuminance("red")).toThrow("Not a hex color");
    expect(() => relativeLuminance("#12345")).toThrow();
    expect(() => relativeLuminance("rgb(0 0 0)")).toThrow();
  });
});

describe("contrastRatio", () => {
  it("matches known WCAG values in either order", () => {
    expect(contrastRatio("#000", "#fff")).toBe(21);
    expect(contrastRatio("#fff", "#000")).toBe(21);
    expect(contrastRatio("#777777", "#777777")).toBe(1);
    // #767676 on white is the classic 4.54:1 grey.
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });
});
