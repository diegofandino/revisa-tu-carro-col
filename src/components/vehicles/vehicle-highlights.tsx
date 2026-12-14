import Link from "next/link";
import type { ReactNode } from "react";
import { DueStatus } from "@/components/due/due-status";
import { pickHighlights } from "@/domain/maintenance/vehicle-due";
import { formatDate, formatKm } from "@/lib/format";
import { dueHeadline, summaryLine, usageShort } from "@/lib/format-due";
import type { VehicleSummary } from "@/server/repositories/vehicles";
import type { VehicleDueView } from "@/server/vehicles/due-batch";
import { readingsPath, registerServicePath, rulesPath } from "@/server/vehicles/paths";

/** "Al día" is already the status; say how many there are instead of repeating it. */
const configuredLine = (n: number) => `${n} ${n === 1 ? "mantenimiento" : "mantenimientos"} en seguimiento`;

/** Anchor of the full list on the same page. */
const DUE_LIST_HREF = "#due-title";

interface CardProps {
  title: string;
  href?: string;
  hiddenLabel?: string;
  status?: string;
  wide?: boolean;
  children: ReactNode;
}

/**
 * Card whose title is the link; its hit area is stretched over the whole card (a link wrapping
 * the article gets no accessible name in WebKit). `hiddenLabel` completes the link's name, which
 * still starts with the visible title (WCAG 2.5.3).
 */
function Card({ title, href, hiddenLabel, status, wide, children }: CardProps) {
  return (
    <li data-wide={wide ? "" : undefined}>
      <article className="highlight-card" data-status={status}>
        <h3 className="highlight-card-title">
          {href ? (
            <Link href={href} className="card-link" aria-label={hiddenLabel ? `${title}: ${hiddenLabel}` : undefined}>
              {title}
            </Link>
          ) : (
            title
          )}
        </h3>
        {children}
      </article>
    </li>
  );
}

interface VehicleHighlightsProps {
  vehicle: VehicleSummary;
  due: VehicleDueView;
}

/** The important things of a vehicle, under the hero of the Resumen tab (task 010d). */
export function VehicleHighlights({ vehicle, due }: VehicleHighlightsProps) {
  const { status, next } = pickHighlights(due.items);
  const archived = vehicle.archivedAt !== null;
  const usage = usageShort(due.avgKmPerDay);

  return (
    <section aria-labelledby="highlights-title" className="stack-section highlights">
      <h2 id="highlights-title" className="visually-hidden">
        Lo importante
      </h2>
      <ul className="highlight-grid">
        {status === null || next === null ? (
          <Card title="Mantenimientos" href={rulesPath(vehicle.id)} hiddenLabel="configurar" wide>
            <p className="highlight-card-value">Configura sus mantenimientos</p>
            <p className="vehicle-card-meta">Cada cuántos km o meses toca cada uno.</p>
          </Card>
        ) : (
          <>
            <Card title="Estado" href={DUE_LIST_HREF} hiddenLabel="ver todos" status={status}>
              <DueStatus status={status} />
              <p className="vehicle-card-meta">
                {status === "ok" ? configuredLine(due.items.length) : summaryLine(due.counts)}
              </p>
            </Card>
            <Card
              title="Lo próximo"
              status={next.evaluation.status}
              hiddenLabel={next.name}
              href={
                next.evaluation.status === "no_baseline" && !archived
                  ? registerServicePath(vehicle.id, next.maintenanceTypeId)
                  : DUE_LIST_HREF
              }
            >
              <p className="highlight-card-value">{next.name}</p>
              <p className="vehicle-card-meta">{dueHeadline(next.kind, next.evaluation)}</p>
            </Card>
          </>
        )}
        <Card
          title="Kilometraje"
          href={readingsPath(vehicle.id)}
          hiddenLabel={archived ? "ver lecturas" : "actualizar"}
        >
          <p className="highlight-card-value">
            {vehicle.currentKm !== null ? formatKm(vehicle.currentKm) : "Sin lecturas"}
          </p>
          <p className="vehicle-card-meta">
            {vehicle.lastReadingDate ? `${formatDate(vehicle.lastReadingDate)} · ` : null}
            <span className="highlight-card-cta">{archived ? "Ver lecturas" : "Actualizar"}</span>
          </p>
        </Card>
        <Card title="Uso promedio">
          <p className="highlight-card-value">{usage ?? "Faltan lecturas"}</p>
          <p className="vehicle-card-meta">
            {usage ? "Según tus lecturas" : "Registra lecturas en días distintos para estimar fechas"}
          </p>
        </Card>
      </ul>
    </section>
  );
}
