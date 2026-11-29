import { VEHICLE_CLASS_LABELS, type VehicleClass } from "@/lib/validation/constants/vehicle";
import type { VehicleSummary } from "@/server/repositories/vehicles";

/** Decorative side views (aria-hidden): the class is also written as text. */
function VehicleArt({ vehicleClass }: { vehicleClass: VehicleClass }) {
  return (
    <svg
      aria-hidden="true"
      className="vehicle-hero-art"
      viewBox="0 0 120 60"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {vehicleClass === "car" ? (
        <>
          <path
            className="vehicle-hero-art-body"
            d="M8 43V33c0-3 2-5 5-6l16-4 13-11c2-2 4-2 6-2h26c2 0 4 1 5 2l11 11h9c4 0 7 3 7 7v13h-6M19 43H8m29 0h46"
          />
          <path d="M46 22l7-8h20l7 8ZM63 14v8" />
          <circle cx="28" cy="43" r="9" />
          <circle cx="92" cy="43" r="9" />
        </>
      ) : (
        <>
          <path d="M24 42 42 22h24l12 10H50M66 22l10-10h8M78 32l18 10M42 22l-6-6h-9" />
          <path className="vehicle-hero-art-body" d="M46 19h20l-4 6H48Z" />
          <circle cx="24" cy="42" r="13" />
          <circle cx="96" cy="42" r="13" />
        </>
      )}
    </svg>
  );
}

/** Large vehicle header of the Resumen tab (task 010d). */
export function VehicleHero({ vehicle }: { vehicle: VehicleSummary }) {
  const details = [VEHICLE_CLASS_LABELS[vehicle.class], vehicle.brand, vehicle.model, vehicle.year]
    .filter(Boolean)
    .join(" · ");
  const archived = vehicle.archivedAt !== null;

  return (
    <header className="vehicle-hero">
      <VehicleArt vehicleClass={vehicle.class} />
      <h1 className="vehicle-hero-title">{vehicle.alias}</h1>
      <p className="vehicle-card-meta">{details}</p>
      {vehicle.plate ? (
        <p className="vehicle-plate">
          <span className="visually-hidden">Placa </span>
          {vehicle.plate}
        </p>
      ) : null}
      {archived ? <p className="notice">Este vehículo está archivado.</p> : null}
    </header>
  );
}
