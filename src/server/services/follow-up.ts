import { type ExistingRule, serviceFollowUp } from "@/domain/maintenance/service-follow-up";
import type { MaintenanceKind } from "@/domain/maintenance/types";
import type { DbError } from "@/server/db-errors";
import type { FormState } from "@/server/forms/form-state";
import { configureRulePath } from "@/server/vehicles/paths";

export const NO_INTERVAL_NOTICE = "Este mantenimiento no tiene intervalo configurado.";
export const AUTO_RULE_CREATED = "Desde ahora le hacemos seguimiento en Próximos mantenimientos.";
export const AUTO_RULE_FAILED = "No pudimos activar su seguimiento automático; agrégalo en Mantenimientos.";
export const CONFIGURE_LINK_LABEL = "Configurar en Mantenimientos";

const UNIQUE_VIOLATION = "23505";

interface AfterServiceSavedInput {
  vehicleId: string;
  type: { id: string; name: string; kind: MaintenanceKind };
  /** Rules of the vehicle for this type, or null when they could not be read (then no follow-up is offered). */
  rules: readonly ExistingRule[] | null;
  /**
   * Revalidates the affected pages. Runs first, so the saved service shows even if the follow-up
   * fails; the pages are re-rendered after the action returns, so they include the new rule too.
   */
  refresh: () => void;
  /** Creates the current rule (no interval) for this legal type under the caller's session. */
  createLegalRule: () => Promise<{ ok: true } | { ok: false; error: DbError }>;
}

/**
 * Runs after a service was saved (task 015a) and builds the success message. A legal document
 * without a current rule gets its rule created; a mechanical type without one gets a notice with a
 * link to configure it. Never fails: the service is already saved, so any problem with the
 * follow-up is reported in the message (with the configure link), never thrown or hidden.
 */
export async function afterServiceSaved({
  vehicleId,
  type,
  rules,
  refresh,
  createLegalRule,
}: AfterServiceSavedInput): Promise<FormState> {
  refresh();
  const saved = `Servicio registrado: ${type.name}.`;
  if (rules === null) return { status: "success", message: saved };

  const link = { href: configureRulePath(vehicleId, type.id), label: CONFIGURE_LINK_LABEL };
  const failed: FormState = { status: "success", message: `${saved} ${AUTO_RULE_FAILED}`, link };

  switch (serviceFollowUp(type.kind, type.id, rules)) {
    case "notice":
      return { status: "success", message: `${saved} ${NO_INTERVAL_NOTICE}`, link };
    case "auto-rule":
      try {
        const rule = await createLegalRule();
        // A concurrent request may have created the current rule first: the item is tracked anyway.
        if (!rule.ok && rule.error.code !== UNIQUE_VIOLATION) return failed;
      } catch {
        return failed;
      }
      return { status: "success", message: `${saved} ${AUTO_RULE_CREATED}` };
    case "none":
      return { status: "success", message: saved };
  }
}
