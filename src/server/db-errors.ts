import { formatKm } from "@/lib/format";

/** Minimal shape of PostgREST/Postgres errors returned by supabase-js. */
export interface DbError {
  code?: string;
  message?: string;
  details?: string | null;
}

export const GENERIC_DB_ERROR = "No pudimos guardar los cambios. Inténtalo de nuevo.";
export const NOT_FOUND_MESSAGE = "No encontramos ese vehículo.";
export const READING_NOT_FOUND_MESSAGE = "No encontramos esa lectura.";

const km = (value: string | undefined) => (value ? ` (${formatKm(Number(value))})` : "");

const P0001_MESSAGES: Record<string, (detail: Record<string, string>) => string> = {
  vehicle_limit_reached: (d) =>
    `Tu plan permite ${d.limit ?? "1"} vehículo${d.limit === "1" || !d.limit ? "" : "s"} activo${d.limit === "1" || !d.limit ? "" : "s"}. Archiva uno o mejora tu plan.`,
  year_out_of_range: () => "El año debe estar entre 1950 y el próximo año.",
  vehicle_not_found: () => NOT_FOUND_MESSAGE,
  immutable_column: () => "Ese dato no se puede cambiar.",
  date_in_future: () => "La fecha no puede ser futura.",
  reading_lower_than_previous: (d) =>
    `El kilometraje no puede ser menor que el de una lectura anterior${km(d.previous_km)}.`,
  reading_higher_than_later: (d) =>
    `El kilometraje no puede ser mayor que el de una lectura posterior${km(d.later_km)}.`,
  reading_not_higher_same_day: (d) =>
    `Ese día ya tiene una lectura${km(d.same_day_km)}. Solo puedes registrar un valor mayor.`,
  correction_reason_required: () => "Escribe un motivo nuevo para esta corrección.",
  last_reading: () => "No puedes eliminar la única lectura del vehículo.",
  service_reading_immutable: () => "Esta lectura viene de un servicio. Para corregirla, anula ese servicio.",
  reading_deleted: () => "Esa lectura ya fue eliminada.",
  interval_required: () => "Escribe cada cuántos km, cada cuántos meses, o ambos.",
  legal_type_has_no_interval: () =>
    "SOAT y técnico-mecánica no usan intervalo: se recuerdan por su fecha de vencimiento.",
  type_not_applicable: () => "Ese mantenimiento no aplica para este tipo de vehículo.",
  maintenance_type_not_found: () => "Elige un mantenimiento de la lista.",
  mechanical_requires_km: () => "Escribe el kilometraje del vehículo cuando se hizo el servicio.",
  legal_requires_expiry: () => "Escribe la fecha de vencimiento que aparece en el documento.",
  service_record_voided: () => "Ese servicio ya fue anulado.",
  service_record_immutable: () => "Los servicios no se editan: anúlalo y regístralo de nuevo.",
  push_subscription_limit_reached: (d) =>
    `Ya tienes avisos activados en ${d.limit ?? "10"} dispositivos. Desactiva uno para activar este.`,
};

/** Parses trigger details like "limit=1" or "previous_km=45000". */
function parseDetail(details: string | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (details ?? "").split(",")) {
    const [key, value] = part.split("=");
    if (key && value !== undefined && /^[a-z_]+$/.test(key.trim()) && /^\d+$/.test(value.trim())) {
      result[key.trim()] = value.trim();
    }
  }
  return result;
}

/**
 * Maps database errors to user-facing Spanish messages. Only known, safe information is shown:
 * never raw messages, SQL, constraint names or internal ids.
 */
export function dbErrorMessage(error: DbError, overrides: { duplicate?: string } = {}): string {
  switch (error.code) {
    case "P0001": {
      const key = error.message ?? "";
      return Object.hasOwn(P0001_MESSAGES, key) ? P0001_MESSAGES[key](parseDetail(error.details)) : GENERIC_DB_ERROR;
    }
    case "23505":
      return overrides.duplicate ?? "Ya tienes un vehículo con esa placa.";
    case "23514":
    case "22P02":
      return "Revisa los datos e inténtalo de nuevo.";
    case "42501":
      return "No tienes permiso para hacer esto.";
    default:
      return GENERIC_DB_ERROR;
  }
}
