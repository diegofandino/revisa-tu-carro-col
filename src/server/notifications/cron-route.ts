import "server-only";
import { randomUUID } from "node:crypto";
import { JOB_LOG_PREFIX } from "./constants/job";
import { cronSecret, isAuthorizedCronRequest } from "./cron-secret";
import { errorName } from "./error-name";
import { NotificationsJobError, runScheduledNotifications } from "./scheduled";

export interface CronRouteDeps {
  secret?: () => string | null;
  job?: (run: { runId: string }) => Promise<unknown>;
  warn?: (line: string) => void;
  newRunId?: () => string;
}

/** Generic bodies only: the caller learns nothing about the configuration or the run. */
const unauthorized = () => new Response(null, { status: 401 });
const failed = () => Response.json({ ok: false }, { status: 500, headers: { "Cache-Control": "no-store" } });

/**
 * GET handler of the daily job route (path target of the `notifications-daily` schedule). The route
 * is public, so the very first step is the `CRON_SECRET` check: missing, too short or a placeholder
 * → 401 (fail closed, logged as `cron_secret_missing`; review F2); wrong or missing `Authorization`
 * → 401 with nothing else touched. Only an authorized request runs the job.
 */
export async function handleCronRequest(
  request: Request,
  {
    secret = cronSecret,
    job = runScheduledNotifications,
    warn = (line) => console.warn(line),
    newRunId = randomUUID,
  }: CronRouteDeps = {},
): Promise<Response> {
  const expected = secret();
  if (expected === null) {
    warn(`${JOB_LOG_PREFIX}: cron_secret_missing`);
    return unauthorized();
  }
  if (!isAuthorizedCronRequest(request.headers.get("authorization"), expected)) return unauthorized();

  // Vercel's request id when present (sanitized downstream), otherwise a fresh one.
  const runId = request.headers.get("x-vercel-id") ?? newRunId();
  try {
    await job({ runId });
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // Expected failures were already logged with a short code. Anything else: the error name only
    // (review F6), never its message, which could carry data from a provider or the database.
    if (!(error instanceof NotificationsJobError)) warn(`${JOB_LOG_PREFIX}: unexpected_${errorName(error)}`);
    return failed();
  }
}
