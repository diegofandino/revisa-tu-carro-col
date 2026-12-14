import type { Metadata } from "next";
import Link from "next/link";
import { DueList } from "@/components/due/due-list";
import { ArchiveButton } from "@/components/vehicles/archive-button";
import { VehicleHero } from "@/components/vehicles/vehicle-hero";
import { VehicleHighlights } from "@/components/vehicles/vehicle-highlights";
import { APP_NAME } from "@/constants/app";
import { todayInBogota } from "@/domain/maintenance/dates";
import { averageLine } from "@/lib/format-due";
import { setArchivedAction } from "@/server/vehicles/actions";
import { loadVehicleDue } from "@/server/vehicles/due";
import { loadDashboardContext, loadVehicleOr404 } from "@/server/vehicles/load";
import { editVehiclePath } from "@/server/vehicles/paths";

export const metadata: Metadata = { title: `Vehículo | ${APP_NAME}` };

/** Resumen tab: hero, highlight cards and the full list of upcoming maintenances (task 010d). */
export default async function VehiclePage({ params }: PageProps<"/panel/vehiculos/[id]">) {
  const { id } = await params;
  const vehicle = await loadVehicleOr404(id);
  const archived = vehicle.archivedAt !== null;
  const { supabase } = await loadDashboardContext();
  const due = await loadVehicleDue(supabase, vehicle.id, todayInBogota());

  return (
    <>
      <VehicleHero vehicle={vehicle} />
      <VehicleHighlights vehicle={vehicle} due={due} />

      <section aria-labelledby="due-title" className="stack-section">
        <h2 id="due-title" className="section-title">
          Próximos mantenimientos
        </h2>
        {due.items.length === 0 ? (
          <p className="panel-lead">
            Configura sus mantenimientos (cada cuántos km o meses) para saber cuándo toca cada uno.
          </p>
        ) : (
          <>
            <p className="vehicle-card-meta">{averageLine(due.avgKmPerDay)}</p>
            <DueList vehicleId={vehicle.id} items={due.items} canRegister={!archived} />
          </>
        )}
      </section>

      <div className="panel-actions">
        {archived ? null : (
          <Link href={editVehiclePath(vehicle.id)} className="btn-secondary btn-link">
            Editar
          </Link>
        )}
        <ArchiveButton
          action={setArchivedAction.bind(null, vehicle.id, !archived)}
          label={archived ? "Desarchivar" : "Archivar"}
          pendingLabel={archived ? "Desarchivando…" : "Archivando…"}
        />
      </div>
    </>
  );
}
