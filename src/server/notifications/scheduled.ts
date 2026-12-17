import "server-only";
import { createIsolatedAuthClient } from "@/lib/supabase/isolated";
import { type VapidConfig, vapidConfig } from "@/server/push/vapid";
import { sendPush } from "@/server/push/web-push";
import { JOB_LOG_PREFIX } from "./constants/job";
import { createJobDb, type JobDb } from "./job-db";
import { notificationsJobSecret } from "./job-secret";
import { type JobLogger, type JobSummary, type RunJobDeps, runNotificationsJob } from "./run";

/** Identifies one run in the logs (Vercel request id or a generated id). */
export interface JobRun {
  runId: string;
}

export interface ScheduledDeps {
  secret?: () => string | null;
  vapid?: () => VapidConfig | null;
  createDb?: (secret: string) => JobDb;
  run?: (deps: RunJobDeps) => Promise<JobSummary>;
  log?: JobLogger;
}

/** Thrown (after logging) so the route answers 500 and the run shows as failed in Vercel's history. */
export class NotificationsJobError extends Error {
  constructor(public readonly reason: string) {
    super(`notifications job failed: ${reason}`);
    this.name = "NotificationsJobError";
  }
}

/** The id may come from a request header: keep only a bounded, log-safe form. */
export function safeRunId(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 100);
  return cleaned === "" ? "unknown" : cleaned;
}

const defaultLog: JobLogger = {
  info: (line) => console.info(line),
  warn: (line) => console.warn(line),
};

/**
 * Entry point of the `notifications-daily` schedule. Checks its own configuration before touching
 * the database: without the job secret or the VAPID keys it logs a short code and stops, so nothing
 * is reserved that could not be sent. The database is reached only through the secret-gated
 * `notifications_*` functions with the publishable key and no user session.
 */
export async function runScheduledNotifications(
  { runId }: JobRun,
  {
    secret = notificationsJobSecret,
    vapid = vapidConfig,
    createDb = (s) => createJobDb(createIsolatedAuthClient(), s),
    run = runNotificationsJob,
    log = defaultLog,
  }: ScheduledDeps = {},
): Promise<JobSummary> {
  const jobSecret = secret();
  if (jobSecret === null) {
    log.warn(`${JOB_LOG_PREFIX}: job_secret_missing`);
    throw new NotificationsJobError("job_secret_missing");
  }
  const vapidKeys = vapid();
  if (vapidKeys === null) {
    log.warn(`${JOB_LOG_PREFIX}: vapid_missing`);
    throw new NotificationsJobError("vapid_missing");
  }
  let db: JobDb;
  try {
    // Client creation reads the public env and may throw: keep it inside the guarded path (review F6).
    db = createDb(jobSecret);
  } catch {
    log.warn(`${JOB_LOG_PREFIX}: db_client_unavailable`);
    throw new NotificationsJobError("db_client_unavailable");
  }
  const summary = await run({
    db,
    vapid: vapidKeys,
    send: sendPush,
    runId: safeRunId(runId),
    log,
  });
  if (summary.status === "failed") throw new NotificationsJobError(summary.reason ?? "unknown");
  return summary;
}
