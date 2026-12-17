/**
 * Lowercase `[a-z0-9_]` form of an error's name, bounded; "error" when there is none. Logs carry only
 * this, never the message, which could hold data from a provider or the database.
 */
export function errorName(error: unknown): string {
  const name =
    error instanceof Error
      ? error.name
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, "")
          .slice(0, 40)
      : "";
  return name === "" ? "error" : name;
}
