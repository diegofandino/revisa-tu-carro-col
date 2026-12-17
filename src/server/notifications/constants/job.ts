// Daily notifications job (task 017d). Bounds keep one run well inside the function's maxDuration
// (src/app/api/jobs/notifications-daily/route.ts); anything left over is picked up by the next run.

/** Environment variable holding the job secret (Vercel Secret, Production). Never logged. */
export const JOB_SECRET_ENV = "NOTIFICATIONS_JOB_SECRET";
/** Same bounds as private.assert_job_secret (017b migration). */
export const JOB_SECRET_MIN_LENGTH = 32;
export const JOB_SECRET_MAX_LENGTH = 256;

/** Placeholder markers used in .env.example; such values are never accepted as secrets (review F1). */
export const PLACEHOLDER_SECRET_PREFIX = "EXAMPLE_";
export const PLACEHOLDER_SECRET_MARKER = "NOT_A_REAL";

/** Vercel's Cron secret (Secret variable, Production): protects the public job route. Never logged. */
export const CRON_SECRET_ENV = "CRON_SECRET";
/** A random secret, e.g. `openssl rand -base64 32` (44 chars); shorter values are refused. */
export const CRON_SECRET_MIN_LENGTH = 32;

/** Public path of the job route (vercel.json schedule `notifications-daily` calls it with GET). */
export const JOB_ROUTE_PATH = "/api/jobs/notifications-daily";

/** Function limit in seconds (route segment config `maxDuration`). */
export const JOB_MAX_DURATION_SECONDS = 60;
/** Total time budget of one run, below maxDuration so the summary is always logged. */
export const JOB_TIME_BUDGET_MS = 45_000;
/** A user's devices are not even tried when less than this is left (their rows wait for the next run). */
export const MIN_SEND_WINDOW_MS = 3_000;
/** Users sent to in parallel (each with its own devices in parallel too). */
export const SEND_CONCURRENCY = 4;
/** Overall deadline for one user's devices (sent in parallel); each request also has its own timeout. */
export const USER_SEND_DEADLINE_MS = 15_000;

/** notifications_due_inputs page size (vehicles per page; the function allows 1–100). */
export const DUE_PAGE_SIZE = 100;
/** At most this many pages per run (10 000 vehicles). */
export const MAX_DUE_PAGES = 100;
/** notifications_claim_retries limit per run (the function allows 1–500). */
export const RETRY_CLAIM_LIMIT = 200;
/** notifications_subscriptions_for accepts at most 500 user ids per call. */
export const SUBSCRIPTION_LOOKUP_CHUNK = 500;

/** A maintenance notice is still useful until the next daily run. */
export const JOB_PUSH_TTL_SECONDS = 24 * 60 * 60;

/** Channel used by this job (email is task 017e). */
export const PUSH_CHANNEL = "push";

/** Prefix of every log line of the job (counts and short codes only). */
export const JOB_LOG_PREFIX = "notifications/job";
