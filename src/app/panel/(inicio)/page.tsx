import type { Metadata } from "next";
import Link from "next/link";
import { DueListCompact } from "@/components/due/due-list";
import { FirstRunSheet } from "@/components/push/first-run-sheet";
import { VehicleCard } from "@/components/vehicles/vehicle-card";
import { APP_NAME } from "@/constants/app";
import { ROUTES } from "@/constants/routes";
import { todayInBogota } from "@/domain/maintenance/dates";
import { sumCounts } from "@/domain/maintenance/vehicle-due";
import { summaryLine } from "@/lib/format-due";
import { pushPublicKey } from "@/server/push/vapid";
import { listActiveVehicles } from "@/server/repositories/vehicles";
import { timed } from "@/server/timing/timed";
import { loadVehiclesDue } from "@/server/vehicles/due";
import { loadCurrentAccount, loadDashboardContext } from "@/server/vehicles/load";
import { vehiclePath } from "@/server/vehicles/paths";

export const metadata: Metadata = { title: `Mis vehículos | ${APP_NAME}` };

/** Upper bound (seconds) for this page and its Server Actions (the first-run sheet subscribes here). */
export const maxDuration = 30;

/** Most urgent maintenances shown per vehicle card. */
const TOP_ITEMS = 3;

export default async function PanelPage() {
  const { supabase } = await loadDashboardContext();
  // Independent reads run in parallel; the due data needs the vehicle ids.
  const [account, vehicles] = await Promise.all([
    loadCurrentAccount(),
    timed("vehicles", () => listActiveVehicles(supabase)),
  ]);
  const limit = account?.vehicleLimit ?? 0;
  const atLimit = vehicles.length >= limit;
  // One batched query per table for all active vehicles (task 015b), not one set per vehicle.
  const dueByVehicle = await loadVehiclesDue(
    supabase,
    vehicles.map((v) => v.id),
    todayInBogota(),
  );
  const dues = vehicles.map((v) => dueByVehicle.get(v.id)).filter((d) => d !== undefined);
  const summary = summaryLine(sumCounts(dues.map((d) => d.counts)));
  const vapidPublicKey = pushPublicKey();

  return (
    <>
      <div className="panel-heading">
        <h1 className="panel-title">Mis vehículos</h1>
        {atLimit ? null : (
          <Link href={ROUTES.newVehicle} className="btn-primary btn-link">
            Agregar vehículo
          </Link>
        )}
      </div>

      {summary ? (
        <p className="due-summary">
          <span className="visually-hidden">Mantenimientos: </span>
          {summary}
        </p>
      ) : null}

      {atLimit ? (
        <p className="notice">
          Tu plan permite {limit} vehículo{limit === 1 ? "" : "s"} activo{limit === 1 ? "" : "s"}. Para agregar otro,
          archiva uno o mejora tu plan.
        </p>
      ) : null}

      {vehicles.length === 0 ? (
        <p className="panel-lead">Agrega tu primer vehículo para empezar a llevar su mantenimiento.</p>
      ) : (
        <ul className="vehicle-list">
          {vehicles.map((vehicle) => {
            const due = dueByVehicle.get(vehicle.id);
            if (!due) return null;
            const urgent = due.items.filter((item) => item.evaluation.status !== "ok").slice(0, TOP_ITEMS);
            return (
              <VehicleCard key={vehicle.id} vehicle={vehicle}>
                {due.items.length === 0 ? (
                  <p className="vehicle-card-meta">Sin mantenimientos configurados</p>
                ) : urgent.length === 0 ? (
                  <p className="vehicle-card-meta">Mantenimientos al día</p>
                ) : (
                  <DueListCompact items={urgent} />
                )}
                <Link href={vehiclePath(vehicle.id)} className="due-more">
                  Ver todo<span className="visually-hidden"> de {vehicle.alias}</span>
                </Link>
              </VehicleCard>
            );
          })}
        </ul>
      )}

      <p className="auth-links">
        <Link href={ROUTES.archivedVehicles}>Ver vehículos archivados</Link>
      </p>

      {/* Task 017f: the "Avisos" card moved to Ajustes; only the first-run offer stays here. Not rendered
          at all when the server has no complete VAPID config (fail safe). */}
      {vapidPublicKey ? <FirstRunSheet vapidPublicKey={vapidPublicKey} /> : null}
    </>
  );
}
