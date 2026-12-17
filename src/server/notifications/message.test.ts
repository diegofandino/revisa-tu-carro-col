import { describe, expect, it } from "bun:test";
import { PUSH_BODY_MAX, PUSH_TITLE_MAX } from "@/server/push/constants/payload";
import { buildGroupPayload, fitLine, groupBody, groupTopic, noticeLine, sortNotices, truncate } from "./message";
import type { Notice } from "./notices";
import { RULE_OIL, RULE_SOAT, RULE_TIRES, SERVICE_1, USER_A, VEHICLE_1, VEHICLE_2 } from "./testing/fixtures";

function notice(overrides: Partial<Notice> = {}): Notice {
  return {
    userId: USER_A,
    vehicleId: VEHICLE_1,
    vehicleAlias: "Mazda 3",
    subjectId: RULE_OIL,
    stage: "overdue",
    cycleKey: SERVICE_1,
    typeName: "Aceite",
    kind: "mechanical",
    remainingDays: null,
    ...overrides,
  };
}

const soat = (days: number | null, stage: Notice["stage"] = "very_soon") =>
  notice({
    vehicleId: VEHICLE_2,
    vehicleAlias: "Himalayan",
    subjectId: RULE_SOAT,
    typeName: "SOAT",
    kind: "legal",
    stage,
    remainingDays: days,
  });

describe("noticeLine", () => {
  it("writes alias and maintenance name with the stage in Spanish", () => {
    expect(noticeLine(notice())).toBe("Mazda 3 — Aceite: vencido");
    expect(noticeLine(notice({ stage: "soon" }))).toBe("Mazda 3 — Aceite: próximo");
    expect(noticeLine(soat(7))).toBe("Himalayan — SOAT: vence en 7 días");
    expect(noticeLine(soat(1))).toBe("Himalayan — SOAT: vence mañana");
    expect(noticeLine(soat(0))).toBe("Himalayan — SOAT: vence hoy");
    expect(noticeLine(soat(null, "soon"))).toBe("Himalayan — SOAT: vence pronto");
    expect(noticeLine(soat(-3, "overdue"))).toBe("Himalayan — SOAT: vencido");
    expect(noticeLine(notice({ stage: "stale_km", typeName: null, kind: null }))).toBe(
      "Mazda 3 — actualiza el kilometraje",
    );
    expect(noticeLine(notice({ typeName: null }))).toBe("Mazda 3 — Mantenimiento: vencido");
  });
});

describe("buildGroupPayload (Q16: one push per user)", () => {
  it("one item: singular title, opens that vehicle", () => {
    const payload = buildGroupPayload([notice()]);
    expect(payload.title).toBe("1 aviso de mantenimiento");
    expect(payload.body).toBe("Mazda 3 — Aceite: vencido");
    expect(payload.url).toBe(`/panel/vehiculos/${VEHICLE_1}`);
    expect(payload.tag).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it("only a stale-km notice: asks to update the odometer", () => {
    expect(buildGroupPayload([notice({ stage: "stale_km", typeName: null, kind: null })]).title).toBe(
      "Actualiza tu kilometraje",
    );
  });

  it("several items: plural title, most urgent first, opens Inicio when vehicles differ", () => {
    const payload = buildGroupPayload([soat(7), notice()]);
    expect(payload.title).toBe("2 avisos de mantenimiento");
    expect(payload.body).toBe("Mazda 3 — Aceite: vencido\nHimalayan — SOAT: vence en 7 días");
    expect(payload.url).toBe("/panel");
  });

  it("several items of one vehicle open that vehicle", () => {
    const payload = buildGroupPayload([
      notice(),
      notice({ subjectId: RULE_TIRES, typeName: "Llantas", stage: "soon" }),
    ]);
    expect(payload.url).toBe(`/panel/vehiculos/${VEHICLE_1}`);
  });

  it("caps the body at 3 lines plus 'y N más'", () => {
    const items = [1, 2, 3, 4, 5].map((i) => notice({ subjectId: `rule-${i}`, typeName: `Tipo ${i}` }));
    const payload = buildGroupPayload(items);
    expect(payload.title).toBe("5 avisos de mantenimiento");
    expect(payload.body.split("\n")).toEqual([
      "Mazda 3 — Tipo 1: vencido",
      "Mazda 3 — Tipo 2: vencido",
      "Mazda 3 — Tipo 3: vencido",
      "y 2 más",
    ]);
  });

  it("rejects an empty group", () => {
    expect(() => buildGroupPayload([])).toThrow(RangeError);
  });

  it("carries no ids, plates or km in the visible text", () => {
    const payload = buildGroupPayload([notice(), soat(7)]);
    for (const text of [payload.title, payload.body]) {
      expect(text).not.toContain(USER_A);
      expect(text).not.toContain(RULE_OIL);
      expect(text).not.toMatch(/\bkm\b/);
    }
  });
});

describe("sortNotices / groupTopic", () => {
  it("orders overdue → very_soon → soon → stale_km", () => {
    const sorted = sortNotices([
      notice({ stage: "stale_km", subjectId: VEHICLE_1, typeName: null }),
      notice({ stage: "soon" }),
      soat(7),
      notice({ stage: "overdue", subjectId: RULE_TIRES }),
    ]);
    expect(sorted.map((n) => n.stage)).toEqual(["overdue", "very_soon", "soon", "stale_km"]);
  });

  it("is stable for the same keys in any order, differs when a key changes, and is a valid Web Push topic", () => {
    const a = groupTopic([notice(), soat(7)]);
    expect(groupTopic([soat(7), notice()])).toBe(a);
    expect(groupTopic([notice({ cycleKey: "other" }), soat(7)])).not.toBe(a);
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  });
});

describe("bounded body (review F7)", () => {
  const ALIAS_MAX = "A".repeat(100); // job-db accepts aliases up to 100 characters
  const TYPE_MAX = "T".repeat(100);

  it("the bounds match the service worker's MAX_TITLE / MAX_BODY", async () => {
    const sw = await Bun.file(`${import.meta.dir}/../../../public/sw.js`).text();
    expect(sw).toContain(`const MAX_BODY = ${PUSH_BODY_MAX};`);
    expect(sw).toContain(`const MAX_TITLE = ${PUSH_TITLE_MAX};`);
    expect(PUSH_BODY_MAX).toBe(240);
  });

  it("worst case: many items with maximum aliases and names stay within 240, keep the stage and 'y N más'", () => {
    const items = Array.from({ length: 50 }, (_, i) =>
      notice({ subjectId: `rule-${i}`, vehicleAlias: ALIAS_MAX, typeName: TYPE_MAX }),
    );
    const payload = buildGroupPayload(items);
    expect(payload.body.length).toBeLessThanOrEqual(PUSH_BODY_MAX);
    expect(payload.title.length).toBeLessThanOrEqual(PUSH_TITLE_MAX);
    const lines = payload.body.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe("y 47 más");
    expect(payload.title).toBe("50 avisos de mantenimiento");
  });

  it("shortens the alias first so the stage text survives", () => {
    const long = notice({ vehicleAlias: ALIAS_MAX, typeName: "Aceite" });
    const line = fitLine(long, 60);
    expect(line.length).toBe(60);
    expect(line.endsWith(" — Aceite: vencido")).toBe(true);
    expect(line).toContain("…");
  });

  it("falls back to cutting the whole line when even the stage text does not fit", () => {
    const line = fitLine(notice({ typeName: TYPE_MAX }), 30);
    expect(line.length).toBeLessThanOrEqual(30);
    expect(line.endsWith("…")).toBe(true);
  });

  it("short lines leave room for a long one (no needless cuts)", () => {
    const body = groupBody(sortNotices([notice(), notice({ subjectId: "r2", vehicleAlias: "Z".repeat(300) })]));
    expect(body.length).toBe(PUSH_BODY_MAX);
    const [first, second] = body.split("\n");
    expect(first).toBe("Mazda 3 — Aceite: vencido");
    // The second line gets everything the first left over, not just half of the body.
    expect(second.length).toBe(PUSH_BODY_MAX - first.length - 1);
  });

  it("one item with maximum alias and name fits whole when possible", () => {
    const legal = notice({
      vehicleAlias: ALIAS_MAX,
      typeName: TYPE_MAX,
      kind: "legal",
      stage: "very_soon",
      remainingDays: 7,
    });
    const body = buildGroupPayload([legal]).body;
    expect(body.length).toBeLessThanOrEqual(PUSH_BODY_MAX);
    expect(body.endsWith(": vence en 7 días")).toBe(true);
  });

  it("truncate never splits an emoji and counts UTF-16 units like the worker", () => {
    expect(truncate("🚗🚗🚗🚗", 6)).toBe("🚗🚗…");
    expect(truncate("🚗🚗🚗🚗", 6).length).toBeLessThanOrEqual(6);
    expect(truncate("corto", 10)).toBe("corto");
    const emojiItems = Array.from({ length: 4 }, (_, i) =>
      notice({ subjectId: `e-${i}`, vehicleAlias: "🏍️".repeat(60), typeName: "SOAT" }),
    );
    expect(buildGroupPayload(emojiItems).body.length).toBeLessThanOrEqual(PUSH_BODY_MAX);
  });
});
