"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";

/** Route segment of each vehicle tab under /panel/vehiculos/[id] (null = the vehicle page itself). */
const VEHICLE_TABS = [
  { key: "resumen", segment: null, label: "Resumen" },
  { key: "lecturas", segment: "lecturas", label: "Lecturas" },
  { key: "reglas", segment: "reglas", label: "Mantenimientos" },
  { key: "servicios", segment: "servicios", label: "Servicios" },
] as const;

export type VehicleTabKey = (typeof VEHICLE_TABS)[number]["key"];

/** Decorative glyphs; the visible label is the accessible name. */
const ICON_PATHS: Record<VehicleTabKey, string> = {
  resumen: "M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z",
  lecturas: "M12 14l4-4M4.6 18a9 9 0 1 1 14.8 0",
  reglas:
    "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9Z",
  servicios: "M9 3h6v3H9ZM9 4.5H6a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5.5a1 1 0 0 0-1-1h-3M9 14l2 2 4-4",
};

/**
 * Segments that belong to a tab without being named after it: Editar → Resumen, and the route group
 * that holds the Resumen page so it gets its own loading skeleton (task 015c; groups are returned
 * by useSelectedLayoutSegment).
 */
const SEGMENT_TO_TAB: Record<string, VehicleTabKey> = { editar: "resumen", "(resumen)": "resumen" };

/**
 * Sections of a vehicle (task 010d): navigation links, not ARIA tabs, so back/forward, deep links
 * and "open in new tab" keep working. The current one gets aria-current="page".
 */
export function VehicleTabs({ hrefs }: { hrefs: Record<VehicleTabKey, string> }) {
  const segment = useSelectedLayoutSegment();
  const current: VehicleTabKey | undefined =
    segment === null ? "resumen" : (SEGMENT_TO_TAB[segment] ?? VEHICLE_TABS.find((t) => t.segment === segment)?.key);

  return (
    <nav aria-label="Secciones del vehículo" className="vehicle-tabs">
      <ul>
        {VEHICLE_TABS.map((tab) => (
          <li key={tab.key}>
            <Link href={hrefs[tab.key]} aria-current={tab.key === current ? "page" : undefined}>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="22"
                height="22"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d={ICON_PATHS[tab.key]} />
              </svg>
              <span>{tab.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
