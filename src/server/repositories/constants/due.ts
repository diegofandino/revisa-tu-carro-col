/** Readings per vehicle inside the 90-day window; far above any real usage (several readings a day). */
export const WINDOW_READINGS_MAX = 500;

/**
 * Vehicles per batched query. Keeps each response well under PostgREST's `max_rows` (1000): at most
 * one current rule and one baseline per catalog type (11 today) per vehicle, and short `in.(…)` URLs.
 */
export const VEHICLES_PER_QUERY = 25;

/**
 * Batched chunks or per-vehicle fallbacks in flight at once for one page render, so a large account
 * never fires an unbounded burst of requests (each fallback issues up to two queries itself).
 */
export const MAX_PARALLEL_LOADS = 4;
