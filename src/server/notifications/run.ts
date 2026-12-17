import "server-only";
import { todayInBogota } from "@/domain/maintenance/dates";
import { sendToDevices } from "@/server/push/send-many";
import type { VapidConfig } from "@/server/push/vapid";
import type { PushSendOutcome, PushTarget, sendPush } from "@/server/push/web-push";
import {
  DUE_PAGE_SIZE,
  JOB_LOG_PREFIX,
  JOB_PUSH_TTL_SECONDS,
  JOB_TIME_BUDGET_MS,
  MAX_DUE_PAGES,
  MIN_SEND_WINDOW_MS,
  PUSH_CHANNEL,
  RETRY_CLAIM_LIMIT,
  SEND_CONCURRENCY,
  SUBSCRIPTION_LOOKUP_CHUNK,
  USER_SEND_DEADLINE_MS,
} from "./constants/job";
import { errorName } from "./error-name";
import type { DbResult, JobDb, SubscriptionRow } from "./job-db";
import { buildGroupPayload, groupTopic } from "./message";
import { type Notice, noticeId, noticesFor, subjectId } from "./notices";

export interface JobLogger {
  info(line: string): void;
  warn(line: string): void;
}

export interface RunJobDeps {
  db: JobDb;
  vapid: VapidConfig;
  send: typeof sendPush;
  /** Wall clock for "today" in Bogotá. */
  now?: () => Date;
  /** Monotonic milliseconds for the time budget. */
  clock?: () => number;
  log?: JobLogger;
  /** Vercel's execution id (logged so duplicate deliveries of one occurrence can be told apart). */
  runId?: string;
  budgetMs?: number;
  userDeadlineMs?: number;
  pageSize?: number;
  maxPages?: number;
}

/** Counts and short codes only: no user ids, endpoints, aliases, emails or secrets. */
export interface JobSummary {
  status: "ok" | "partial" | "failed";
  /** Short reason when status is not ok. */
  reason: string | null;
  pages: number;
  invalidRows: number;
  retriesClaimed: number;
  retriesResent: number;
  retriesUnchecked: number;
  obsolete: number;
  reserved: number;
  alreadyHandled: number;
  dbErrors: number;
  usersNotified: number;
  usersFailed: number;
  /** Users whose push was not attempted this run (time budget or device lookup failure). */
  deferred: number;
  /** Claimed retries left pending again (unchecked or deferred): each already used one attempt. */
  deferredAttemptBurned: number;
  notificationsSent: number;
  notificationsFailed: number;
  devicesGone: number;
  purged: number;
  durationMs: number;
}

/** Errors after which no retry can help (§3b): malformed request, or nowhere left to deliver. */
const PERMANENT_CODES = new Set(["http_400", "http_413", "invalid_endpoint", "no_subscription", "push_gone"]);
const CODE_PATTERN = /^[a-z0-9_]{1,40}$/;

const defaultLog: JobLogger = {
  info: (line) => console.info(line),
  warn: (line) => console.warn(line),
};

interface Group {
  /** Log row ids to mark after sending. */
  logIds: string[];
  notices: Notice[];
  keys: Set<string>;
  /** How many of `logIds` are claimed retries (their attempt is already counted). */
  retries: number;
}

/** Failure of one user's send when no device accepted it: short code + whether a retry can help. */
export function classifyGroupFailure(
  outcomes: readonly PushSendOutcome[],
  devices: number,
): { code: string; permanent: boolean } {
  if (devices === 0) return { code: "no_subscription", permanent: true };
  const failed = outcomes.flatMap((o) =>
    o.status === "failed" ? [CODE_PATTERN.test(o.code) ? o.code : "send_error"] : [],
  );
  if (failed.length === 0) return { code: "push_gone", permanent: true };
  const temporary = failed.find((code) => !PERMANENT_CODES.has(code));
  return temporary === undefined ? { code: failed[0], permanent: true } : { code: temporary, permanent: false };
}

/**
 * One daily run (task 017d §2):
 * 1. claim retries (failed and due, or pending with an expired lease);
 * 2. read the stage inputs page by page and compute current notices with the 017a domain;
 * 3. re-check each retry against the fresh data (same stage and cycle → resend, else obsolete);
 * 4. reserve every current notice (insert … on conflict do nothing; null = already handled);
 * 5. one grouped push per user (Q16) to all their devices, users in a bounded parallel pool; mark
 *    sent / failed; 404/410 deletes the device;
 * 6. purge old log rows.
 * Bounded by a time budget below maxDuration: whatever is left stays pending and the next run (or the
 * lease expiry) picks it up. Never throws for expected failures; the summary says what happened.
 */
export async function runNotificationsJob(deps: RunJobDeps): Promise<JobSummary> {
  const {
    db,
    vapid,
    send,
    now = () => new Date(),
    clock = () => performance.now(),
    log = defaultLog,
    runId,
    budgetMs = JOB_TIME_BUDGET_MS,
    userDeadlineMs = USER_SEND_DEADLINE_MS,
    pageSize = DUE_PAGE_SIZE,
    maxPages = MAX_DUE_PAGES,
  } = deps;
  const start = clock();
  const remaining = () => budgetMs - (clock() - start);
  const summary: JobSummary = {
    status: "ok",
    reason: null,
    pages: 0,
    invalidRows: 0,
    retriesClaimed: 0,
    retriesResent: 0,
    retriesUnchecked: 0,
    obsolete: 0,
    reserved: 0,
    alreadyHandled: 0,
    dbErrors: 0,
    usersNotified: 0,
    usersFailed: 0,
    deferred: 0,
    deferredAttemptBurned: 0,
    notificationsSent: 0,
    notificationsFailed: 0,
    devicesGone: 0,
    purged: 0,
    durationMs: 0,
  };
  const partial = (reason: string) => {
    if (summary.status === "ok") {
      summary.status = "partial";
      summary.reason = reason;
    }
  };
  const finish = () => {
    summary.durationMs = Math.round(clock() - start);
    // Separate line so an alert can match it (review F3): retries that lost an attempt without a send.
    if (summary.deferredAttemptBurned > 0) {
      log.warn(`${JOB_LOG_PREFIX}: deferred_attempt_burned=${summary.deferredAttemptBurned}`);
    }
    const line = `${JOB_LOG_PREFIX}: ${JSON.stringify({ runId: runId ?? null, ...summary })}`;
    if (summary.status === "ok") log.info(line);
    else log.warn(line);
    return summary;
  };
  const fail = (reason: string) => {
    summary.status = "failed";
    summary.reason = reason;
    return finish();
  };
  /** Value of a successful call, or undefined (counted as a database error) when it failed. */
  const checked = <T>(result: DbResult<T>): T | undefined => {
    if (result.ok) return result.value;
    summary.dbErrors += 1;
    return undefined;
  };

  try {
    const today = todayInBogota(now());

    // 1. Retries first, so this run's reservations never collide with rows still being retried.
    const claim = await db.claimRetries(RETRY_CLAIM_LIMIT);
    if (!claim.ok && claim.code === "denied") return fail("job_secret_rejected");
    const retries = checked(claim) ?? [];
    if (!claim.ok) partial("retry_claim_failed");
    summary.retriesClaimed = retries.length;

    // 2. Current notices, page by page.
    const current = new Map<string, Notice>();
    const notices: Notice[] = [];
    let complete = false;
    let after: string | null = null;
    while (summary.pages < maxPages) {
      if (remaining() <= MIN_SEND_WINDOW_MS) break;
      const page = await db.dueInputs(pageSize, after);
      if (!page.ok) {
        if (page.code === "denied") return fail("job_secret_rejected");
        summary.dbErrors += 1;
        break;
      }
      summary.pages += 1;
      summary.invalidRows += page.value.invalid;
      for (const row of page.value.rows) {
        for (const notice of noticesFor(row, today)) {
          current.set(subjectId(notice), notice);
          notices.push(notice);
        }
      }
      if (page.value.vehicles < pageSize || page.value.lastVehicleId === null) {
        complete = true;
        break;
      }
      after = page.value.lastVehicleId;
    }
    if (!complete) partial("due_inputs_incomplete");
    if (summary.invalidRows > 0) partial("invalid_rows");

    const groups = new Map<string, Group>();
    const addToGroup = (logId: string, notice: Notice, isRetry = false) => {
      let group = groups.get(notice.userId);
      if (!group) {
        group = { logIds: [], notices: [], keys: new Set(), retries: 0 };
        groups.set(notice.userId, group);
      }
      group.logIds.push(logId);
      if (isRetry) group.retries += 1;
      const key = noticeId(notice);
      if (!group.keys.has(key)) {
        group.keys.add(key);
        group.notices.push(notice);
      }
    };

    // 3. Re-check retries with fresh data (§3b "still relevant?").
    for (const retry of retries) {
      if (retry.channel !== PUSH_CHANNEL) {
        // Email is task 017e; nothing reserves email rows yet. Retried later, then given up.
        checked(await db.markFailed(retry.id, "channel_unsupported", false));
        continue;
      }
      const fresh = current.get(subjectId({ userId: retry.user_id, subjectId: retry.subject_id }));
      if (fresh === undefined && (!complete || summary.invalidRows > 0)) {
        // Not seen, but the data may be incomplete (run cut short, or rows dropped as invalid; review
        // F4): never mark obsolete on missing data. Left pending; its lease expires, next run decides.
        summary.retriesUnchecked += 1;
        summary.deferredAttemptBurned += 1;
        continue;
      }
      if (fresh === undefined || fresh.stage !== retry.stage || fresh.cycleKey !== retry.cycle_key) {
        // A service or reading started a new cycle, the stage moved on, or the subject is gone.
        if (checked(await db.markObsolete(retry.id))) summary.obsolete += 1;
        continue;
      }
      summary.retriesResent += 1;
      addToGroup(retry.id, fresh, true);
    }

    // 4. Reserve current notices; null = already handled by an earlier (or concurrent) run.
    const queued = new Set(
      retries.map((r) =>
        noticeId({ userId: r.user_id, subjectId: r.subject_id, stage: r.stage, cycleKey: r.cycle_key }),
      ),
    );
    for (const notice of notices) {
      if (queued.has(noticeId(notice))) continue;
      if (remaining() <= MIN_SEND_WINDOW_MS) {
        partial("time_budget");
        break;
      }
      queued.add(noticeId(notice));
      const reserved = await db.reserve(notice);
      if (!reserved.ok) {
        summary.dbErrors += 1;
        continue;
      }
      if (reserved.value === null) {
        summary.alreadyHandled += 1;
        continue;
      }
      summary.reserved += 1;
      addToGroup(reserved.value, notice);
    }

    // 5. One grouped push per user, to all of that user's devices.
    if (groups.size > 0) {
      const userIds = [...groups.keys()];
      const devicesByUser = new Map<string, SubscriptionRow[]>();
      let lookupOk = true;
      for (let i = 0; i < userIds.length; i += SUBSCRIPTION_LOOKUP_CHUNK) {
        const subs = await db.subscriptionsFor(userIds.slice(i, i + SUBSCRIPTION_LOOKUP_CHUNK));
        if (!subs.ok) {
          summary.dbErrors += 1;
          lookupOk = false;
          break;
        }
        for (const sub of subs.value) {
          const list = devicesByUser.get(sub.user_id) ?? [];
          list.push(sub);
          devicesByUser.set(sub.user_id, list);
        }
      }

      /**
       * A deferred group's rows stay pending: next run claims them as retries, which costs one of the
       * 3 attempts (017b lease design). Residual risk (review F3): a user deferred on 3 consecutive
       * days gives up that notice. Sending in a bounded parallel pool keeps deferral rare at our scale.
       */
      const deferGroup = (group: Group) => {
        summary.deferred += 1;
        summary.deferredAttemptBurned += group.retries;
      };

      const sendGroup = async (userId: string, group: Group) => {
        const left = remaining();
        if (left <= MIN_SEND_WINDOW_MS) {
          deferGroup(group);
          partial("time_budget");
          return;
        }
        const devices = devicesByUser.get(userId) ?? [];
        const targets: PushTarget[] = devices.map((d) => ({
          endpoint: d.endpoint,
          keys: { p256dh: d.p256dh, auth: d.auth },
        }));
        const outcomes = await sendToDevices(
          targets,
          buildGroupPayload(group.notices),
          vapid,
          send,
          Math.min(userDeadlineMs, left - MIN_SEND_WINDOW_MS / 2),
          { ttlSeconds: JOB_PUSH_TTL_SECONDS, topic: groupTopic(group.notices) },
        );

        for (const [index, outcome] of outcomes.entries()) {
          if (outcome.status === "sent") checked(await db.touchSubscription(devices[index].id));
          if (outcome.status === "gone") {
            summary.devicesGone += 1;
            checked(await db.deleteSubscription(devices[index].id));
          }
        }

        if (outcomes.some((o) => o.status === "sent")) {
          summary.usersNotified += 1;
          for (const id of group.logIds) {
            if (checked(await db.markSent(id))) summary.notificationsSent += 1;
          }
        } else {
          summary.usersFailed += 1;
          const { code, permanent } = classifyGroupFailure(outcomes, devices.length);
          for (const id of group.logIds) {
            if (checked(await db.markFailed(id, code, permanent))) summary.notificationsFailed += 1;
          }
        }
      };

      if (!lookupOk) {
        // Without the device list nothing is sent; reserved rows stay pending until their lease expires.
        for (const group of groups.values()) deferGroup(group);
        partial("subscriptions_failed");
      } else {
        const queue = [...groups.entries()];
        const worker = async () => {
          for (let next = queue.shift(); next !== undefined; next = queue.shift()) await sendGroup(...next);
        };
        await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, queue.length) }, worker));
      }
    }

    // 6. Retention (Q11), once per run.
    summary.purged = checked(await db.purgeOldLog()) ?? 0;
    if (summary.dbErrors > 0) partial("db_errors");
    return finish();
  } catch (error) {
    // Name only: messages can carry data from a provider or the database.
    return fail(`unexpected_${errorName(error)}`);
  }
}
