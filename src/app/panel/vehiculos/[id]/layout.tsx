import Link from "next/link";
import { VehicleTabs } from "@/components/vehicles/vehicle-tabs";
import { ROUTES } from "@/constants/routes";
import { loadVehicleOr404 } from "@/server/vehicles/load";
import { readingsPath, rulesPath, servicesPath, vehiclePath } from "@/server/vehicles/paths";

/**
 * Shared frame of a vehicle's pages (task 010d): back link + section tabs. Authorization stays in
 * each page (they call loadVehicleOr404 too; memoized, so it is one query per request).
 */
export default async function VehicleLayout({ children, params }: LayoutProps<"/panel/vehiculos/[id]">) {
  const { id } = await params;
  const vehicle = await loadVehicleOr404(id);
  const archived = vehicle.archivedAt !== null;

  return (
    <div className="vehicle-frame">
      <p className="auth-links">
        <Link href={archived ? ROUTES.archivedVehicles : ROUTES.dashboard}>
          ← {archived ? "Archivados" : "Mis vehículos"}
        </Link>
      </p>
      <VehicleTabs
        hrefs={{
          resumen: vehiclePath(vehicle.id),
          lecturas: readingsPath(vehicle.id),
          reglas: rulesPath(vehicle.id),
          servicios: servicesPath(vehicle.id),
        }}
      />
      {children}
    </div>
  );
}
