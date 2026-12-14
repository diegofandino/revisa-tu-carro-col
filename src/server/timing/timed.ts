import "server-only";
import { after } from "next/server";
import { cache } from "react";
import { formatServerTiming, isServerTimingEnabled, type TimingSpan } from "@/lib/timing/server-timing";

/**
 * Spans of the current request (React `cache`: one list per server render). Server Components cannot
 * set response headers, so the list is written to the server log in `Server-Timing` format once the
 * response is finished. Only names and durations are logged: never ids, emails or query values.
 */
const requestSpans = cache((): TimingSpan[] => {
  const spans: TimingSpan[] = [];
  try {
    after(() => {
      if (spans.length > 0) console.info(`[server-timing] ${formatServerTiming(spans)}`);
    });
  } catch {
    // Outside a request scope there is nothing to report.
  }
  return spans;
});

/** Measures `fn` as span `name` (see isServerTimingEnabled: dev or explicit opt-in; never in production). */
export async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (!isServerTimingEnabled(process.env)) return fn();
  const start = performance.now();
  try {
    return await fn();
  } finally {
    requestSpans().push({ name, start, dur: performance.now() - start });
  }
}
