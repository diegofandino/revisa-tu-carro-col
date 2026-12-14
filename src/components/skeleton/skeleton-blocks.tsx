/**
 * Small placeholder pieces shared by the route skeletons (task 015c). Each reuses the real
 * element and class of the content it stands for; an empty text element becomes one rounded bar
 * whose length is set with `data-width` (see globals.css, "Skeleton loading").
 */

/** Items in the compact due list of a vehicle card (the real one shows up to 3); static keys. */
const COMPACT_DUE_KEYS = ["due-1", "due-2"] as const;
/** Rows of a history list; static keys. */
const ROW_KEYS = ["row-1", "row-2", "row-3"] as const;

/** One vehicle card of the dashboard or of the archived list. */
export function VehicleCardSkeleton({ variant }: { variant: "due" | "archived" }) {
  return (
    <li className="vehicle-card">
      <p className="vehicle-card-title" data-width="60" />
      <p className="vehicle-card-meta" data-width="75" />
      <p className="vehicle-card-km" data-width="40" />
      {variant === "due" ? (
        <>
          <ul className="due-list-compact">
            {COMPACT_DUE_KEYS.map((key) => (
              <li key={key} className="due-compact-item">
                <p data-width="25" />
                <p data-width="90" />
              </li>
            ))}
          </ul>
          <p className="due-more" data-width="25" />
        </>
      ) : (
        <span className="btn-secondary sk-control" />
      )}
    </li>
  );
}

/** A labelled field: label bar + input-sized block. */
function FieldSkeleton() {
  return (
    <div className="field">
      <p className="field-label" data-width="40" />
      <div className="field-control">
        <span className="field-input sk-control" />
      </div>
    </div>
  );
}

/**
 * An add/register form: title, fields, primary button. `fields: 3` = a type select on its own row,
 * then two fields side by side (rules, services); `fields: 2` = two fields side by side (readings).
 */
export function FormSkeleton({ fields }: { fields: 2 | 3 }) {
  return (
    <div className="auth-form">
      <p className="section-title" data-width="40" />
      {fields === 3 ? <FieldSkeleton /> : null}
      <div className="field-row">
        <FieldSkeleton />
        <FieldSkeleton />
      </div>
      <span className="btn-primary sk-control" />
    </div>
  );
}

/** A titled history list (readings, rules, services). */
export function ListSkeleton() {
  return (
    <section className="stack-section">
      <p className="section-title" data-width="40" />
      <ol className="readings-list">
        {ROW_KEYS.map((key) => (
          <li key={key} className="reading-item">
            <div>
              <p className="reading-km" data-width="40" />
              <p className="vehicle-card-meta" data-width="60" />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Page title plus a two-line lead paragraph. */
export function TitleSkeleton() {
  return (
    <>
      <p className="panel-title" data-width="60" />
      <p className="panel-lead">
        <span className="sk-line" data-width="90" />
        <span className="sk-line" data-width="60" />
      </p>
    </>
  );
}
