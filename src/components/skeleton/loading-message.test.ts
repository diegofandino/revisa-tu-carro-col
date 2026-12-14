import { describe, expect, test } from "bun:test";
import { LOADING_MESSAGE } from "./constants/loading";
import { nextLoadingMessage } from "./loading-message";

describe("nextLoadingMessage", () => {
  test("first announcement is the plain Spanish message", () => {
    expect(nextLoadingMessage("")).toBe("Cargando…");
    expect(LOADING_MESSAGE).toBe("Cargando…");
  });

  test("a repeat differs by a trailing no-break space, then alternates back", () => {
    const second = nextLoadingMessage(LOADING_MESSAGE);
    expect(second).toBe("Cargando… ");
    expect(second).not.toBe(LOADING_MESSAGE);
    expect(nextLoadingMessage(second)).toBe(LOADING_MESSAGE);
  });

  test("accepts a custom message", () => {
    expect(nextLoadingMessage("", "Cargando vehículos…")).toBe("Cargando vehículos…");
    expect(nextLoadingMessage("Cargando vehículos…", "Cargando vehículos…")).toBe("Cargando vehículos… ");
  });
});
