/** One measured step of a request (milliseconds from `performance.now()`). */
export interface TimingSpan {
  name: string;
  start: number;
  dur: number;
}

interface TimingEnv {
  NODE_ENV?: string;
  VERCEL_ENV?: string;
  ENABLE_SERVER_TIMING?: string;
}

/**
 * Server-Timing is a measuring aid (task 015b): on in local development (`next dev`), and in any
 * other build only with the explicit opt-in `ENABLE_SERVER_TIMING=1` (e.g. a preview or a local
 * `next start`). Never in a Vercel production deployment, whatever the other variables say.
 */
export function isServerTimingEnabled(env: TimingEnv): boolean {
  if (env.VERCEL_ENV === "production") return false;
  return env.ENABLE_SERVER_TIMING === "1" || env.NODE_ENV === "development";
}

/** Server-Timing metric names are HTTP tokens: anything else becomes "-". */
function metricName(name: string): string {
  return name.replace(/[^A-Za-z0-9!#$%&'*+.^_`|~-]/g, "-") || "-";
}

/**
 * `Server-Timing` value (e.g. `auth;dur=3.2, vehicles;dur=12.0, total;dur=15.4`). `total` is the wall
 * time from the first span start to the last span end, so parallel spans are not double counted;
 * it is left out with `withTotal: false` (a single span, where it would only repeat it).
 */
export function formatServerTiming(spans: readonly TimingSpan[], { withTotal = true } = {}): string {
  if (spans.length === 0) return "";
  const first = Math.min(...spans.map((s) => s.start));
  const last = Math.max(...spans.map((s) => s.start + s.dur));
  return [...spans, ...(withTotal ? [{ name: "total", start: first, dur: last - first }] : [])]
    .map((s) => `${metricName(s.name)};dur=${s.dur.toFixed(1)}`)
    .join(", ");
}
