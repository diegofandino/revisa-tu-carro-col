import { FormSkeleton, ListSkeleton, TitleSkeleton, VehicleCardSkeleton } from "./skeleton-blocks";
import { SkeletonView } from "./skeleton-view";

/** Placeholder cards on the dashboard and the archived list (static keys). */
const CARD_KEYS = ["card-1", "card-2"] as const;
/** Highlight cards under the hero (the real grid has 3 or 4). */
const HIGHLIGHT_KEYS = ["highlight-1", "highlight-2", "highlight-3", "highlight-4"] as const;
/** Rows in the Resumen due list. */
const DUE_KEYS = ["due-1", "due-2", "due-3"] as const;

/** /panel: heading + add button, summary line, vehicle cards, archived link. */
export function DashboardSkeleton() {
  return (
    <SkeletonView name="dashboard">
      <div className="panel-heading">
        <p className="panel-title" data-width="40" />
        <span className="btn-primary btn-link sk-control" data-width="button" />
      </div>
      <p className="due-summary" data-width="60" />
      <ul className="vehicle-list">
        {CARD_KEYS.map((key) => (
          <VehicleCardSkeleton key={key} variant="due" />
        ))}
      </ul>
      <p className="auth-links">
        <span className="sk-line" data-width="40" />
      </p>
    </SkeletonView>
  );
}

/** Resumen tab: hero, highlight cards, upcoming maintenances, actions (back link and tabs stay). */
export function VehicleSummarySkeleton() {
  return (
    <SkeletonView name="vehicle-summary">
      <div className="vehicle-hero">
        <span className="vehicle-hero-art sk-block" />
        <p className="vehicle-hero-title" data-width="60" />
        <p className="vehicle-card-meta" data-width="40" />
      </div>
      <section className="stack-section highlights">
        <ul className="highlight-grid">
          {HIGHLIGHT_KEYS.map((key) => (
            <li key={key}>
              <div className="highlight-card">
                <p className="highlight-card-title" data-width="40" />
                <p className="highlight-card-value" data-width="75" />
                <p className="vehicle-card-meta" data-width="90" />
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section className="stack-section">
        <p className="section-title" data-width="60" />
        <p className="vehicle-card-meta" data-width="75" />
        <ul className="due-list">
          {DUE_KEYS.map((key) => (
            <li key={key} className="due-item">
              <div className="due-item-head">
                <p className="due-item-name" data-width="40" />
                <p className="due-status" data-width="25" />
              </div>
              <p className="due-item-headline" data-width="75" />
              <p className="vehicle-card-meta" data-width="60" />
            </li>
          ))}
        </ul>
      </section>
      <div className="panel-actions">
        <span className="btn-secondary btn-link sk-control" />
        <span className="btn-secondary btn-link sk-control" />
      </div>
    </SkeletonView>
  );
}

interface VehicleSectionSkeletonProps {
  /** Readings and services show the form above the history; rules list first. */
  formFirst: boolean;
  fields: 2 | 3;
}

/** Lecturas, Mantenimientos and Servicios tabs: title + lead, a form and a history list. */
export function VehicleSectionSkeleton({ formFirst, fields }: VehicleSectionSkeletonProps) {
  return (
    <SkeletonView name={formFirst ? "vehicle-section-form-first" : "vehicle-section-list-first"}>
      <TitleSkeleton />
      {formFirst ? (
        <>
          <FormSkeleton fields={fields} />
          <ListSkeleton />
        </>
      ) : (
        <>
          <ListSkeleton />
          <FormSkeleton fields={fields} />
        </>
      )}
    </SkeletonView>
  );
}

/** /panel/vehiculos/archivados: back link, title + lead, cards with their action. */
export function ArchivedSkeleton() {
  return (
    <SkeletonView name="archived">
      <p className="auth-links">
        <span className="sk-line" data-width="25" />
      </p>
      <TitleSkeleton />
      <ul className="vehicle-list">
        {CARD_KEYS.map((key) => (
          <VehicleCardSkeleton key={key} variant="archived" />
        ))}
      </ul>
    </SkeletonView>
  );
}

/** /panel/ajustes (task 017f): back link, title, then one card per section (Avisos, Cuenta). */
export function SettingsSkeleton() {
  return (
    <SkeletonView name="settings">
      <p className="auth-links">
        <span className="sk-line" data-width="25" />
      </p>
      <p className="panel-title" data-width="40" />
      <div className="settings-list">
        <section className="settings-section">
          <p className="section-title" data-width="25" />
          <p className="settings-section-lead">
            <span className="sk-line" data-width="90" />
            <span className="sk-line" data-width="60" />
          </p>
          <p className="push-card-text" data-width="75" />
          <span className="btn-primary sk-control" />
        </section>
        <section className="settings-section">
          <p className="section-title" data-width="25" />
          <p className="settings-account" data-width="75" />
          <span className="btn-secondary sk-control" />
        </section>
      </div>
    </SkeletonView>
  );
}
