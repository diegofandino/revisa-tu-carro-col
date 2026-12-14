import type { Metadata } from "next";
import { AddReadingForm } from "@/components/readings/add-reading-form";
import { ReadingsHistory } from "@/components/readings/readings-history";
import { APP_NAME } from "@/constants/app";
import { todayInBogota } from "@/domain/maintenance/dates";
import { addReadingAction, changeReadingAction } from "@/server/readings/actions";
import { listReadings } from "@/server/repositories/readings";
import { timed } from "@/server/timing/timed";
import { loadDashboardContext, loadVehicleOr404 } from "@/server/vehicles/load";

export const metadata: Metadata = { title: `Lecturas | ${APP_NAME}` };

/** Lecturas tab (task 010d): the reading form and history, moved from the vehicle page. */
export default async function ReadingsPage({ params }: PageProps<"/panel/vehiculos/[id]/lecturas">) {
  const { id } = await params;
  const vehicle = await loadVehicleOr404(id);
  const archived = vehicle.archivedAt !== null;
  const { supabase } = await loadDashboardContext();
  const today = todayInBogota();
  const readings = await timed("readings", () => listReadings(supabase, vehicle.id));

  return (
    <>
      <h1 className="panel-title">Lecturas de {vehicle.alias}</h1>
      <p className="panel-lead">
        Anota el kilometraje de vez en cuando: con él calculamos cuándo toca cada mantenimiento.
      </p>

      {archived ? (
        <p className="notice">Desarchiva el vehículo para agregar lecturas.</p>
      ) : (
        <AddReadingForm action={addReadingAction.bind(null, vehicle.id)} today={today} />
      )}

      <ReadingsHistory
        readings={readings}
        changeAction={changeReadingAction.bind(null, vehicle.id)}
        today={today}
        editable={!archived}
      />
    </>
  );
}
