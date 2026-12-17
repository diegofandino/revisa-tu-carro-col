import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { NotificationStage } from "@/domain/notifications/types";
import { PUSH_CHANNEL } from "./constants/job";

/**
 * Typed access to the 017b job functions (`public.notifications_*`). The only way the job reaches the
 * database: publishable key, no user session, every call carries the job secret. supabase-js sends
 * `rpc()` as POST (the functions are VOLATILE), so the secret never travels in a URL.
 * Responses are parsed (not trusted blindly); errors become short codes, never messages or payloads.
 */
export type DbResult<T> = { ok: true; value: T } | { ok: false; code: DbErrorCode };
/** `denied`: wrong or unknown job secret (42501). */
export type DbErrorCode = "denied" | "rpc_error" | "bad_response";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.uuid();
const stage = z.enum(["soon", "very_soon", "overdue", "stale_km"]);

const baselineSchema = z.object({
  service_id: uuid,
  service_date: isoDate,
  km: z.number().int().nullable(),
  expires_on: isoDate.nullable(),
  is_approximate: z.boolean(),
});

const ruleSchema = z.object({
  rule_id: uuid,
  type_name: z.string().min(1).max(100),
  kind: z.enum(["mechanical", "legal"]),
  interval_km: z.number().int().positive().nullable(),
  interval_months: z.number().int().positive().nullable(),
  baseline: baselineSchema.nullable(),
});

const dueRowSchema = z.object({
  user_id: uuid,
  vehicle_id: uuid,
  vehicle_alias: z.string().min(1).max(100),
  rules: z.array(ruleSchema),
  readings: z.array(z.object({ date: isoDate, km: z.number().int().nonnegative() })),
});

const retrySchema = z.object({
  id: uuid,
  user_id: uuid,
  subject_id: uuid,
  stage,
  cycle_key: z.string().min(1).max(64),
  channel: z.enum(["push", "email"]),
  attempts: z.number().int(),
});

const subscriptionSchema = z.object({
  id: uuid,
  user_id: uuid,
  endpoint: z.string(),
  p256dh: z.string(),
  auth: z.string(),
});

export type DueRuleRow = z.infer<typeof ruleSchema>;
export type DueRow = z.infer<typeof dueRowSchema>;
export type RetryRow = z.infer<typeof retrySchema>;
export type SubscriptionRow = z.infer<typeof subscriptionSchema>;

export interface DuePage {
  /** Rows that passed validation. */
  rows: DueRow[];
  /** Rows dropped because their shape was unexpected (counted, never logged). */
  invalid: number;
  /** Distinct vehicles in the page (a vehicle's member rows are never split across pages). */
  vehicles: number;
  /** Cursor for the next page (last vehicle id), or null when the page was empty. */
  lastVehicleId: string | null;
}

export interface ReserveInput {
  userId: string;
  subjectId: string;
  stage: NotificationStage;
  cycleKey: string;
}

/** What the job needs from the database; a fake implements it in unit tests. */
export interface JobDb {
  dueInputs(limit: number, after: string | null): Promise<DbResult<DuePage>>;
  /** The new log id, or null when the key was already handled. */
  reserve(input: ReserveInput): Promise<DbResult<string | null>>;
  claimRetries(limit: number): Promise<DbResult<RetryRow[]>>;
  markSent(id: string): Promise<DbResult<boolean>>;
  /** Returns the new status (`failed` or `gave_up`), or null when the row was no longer pending. */
  markFailed(id: string, code: string, permanent: boolean): Promise<DbResult<string | null>>;
  markObsolete(id: string): Promise<DbResult<boolean>>;
  subscriptionsFor(userIds: string[]): Promise<DbResult<SubscriptionRow[]>>;
  deleteSubscription(id: string): Promise<DbResult<boolean>>;
  touchSubscription(id: string): Promise<DbResult<boolean>>;
  purgeOldLog(): Promise<DbResult<number>>;
}

interface RpcError {
  code?: string;
}

function failure(error: RpcError): { ok: false; code: DbErrorCode } {
  return { ok: false, code: error.code === "42501" ? "denied" : "rpc_error" };
}

/** Builds the JobDb over a Supabase client that has no user session (publishable key only). */
export function createJobDb(supabase: SupabaseClient, secret: string): JobDb {
  async function call<T>(fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<DbResult<T>> {
    const { data, error } = await supabase.rpc(fn, { p_secret: secret, ...args });
    if (error) return failure(error as RpcError);
    const parsed = schema.safeParse(data);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, code: "bad_response" };
  }

  return {
    async dueInputs(limit, after) {
      const { data, error } = await supabase.rpc("notifications_due_inputs", {
        p_secret: secret,
        p_limit: limit,
        p_after: after,
      });
      if (error) return failure(error as RpcError);
      if (!Array.isArray(data)) return { ok: false, code: "bad_response" };
      const rows: DueRow[] = [];
      const vehicles = new Set<string>();
      let lastVehicleId: string | null = null;
      let invalid = 0;
      for (const raw of data as unknown[]) {
        // The cursor follows every returned row (valid or not), so a bad row never stalls paging.
        const vehicleId = (raw as { vehicle_id?: unknown } | null)?.vehicle_id;
        if (typeof vehicleId === "string") {
          vehicles.add(vehicleId);
          lastVehicleId = vehicleId;
        }
        const parsed = dueRowSchema.safeParse(raw);
        if (parsed.success) rows.push(parsed.data);
        else invalid += 1;
      }
      return { ok: true, value: { rows, invalid, vehicles: vehicles.size, lastVehicleId } };
    },
    reserve: ({ userId, subjectId, stage: s, cycleKey }) =>
      call(
        "notifications_reserve",
        {
          p_user_id: userId,
          p_subject_id: subjectId,
          p_stage: s,
          p_cycle_key: cycleKey,
          p_channel: PUSH_CHANNEL,
        },
        uuid.nullable(),
      ),
    claimRetries: (limit) => call("notifications_claim_retries", { p_limit: limit }, z.array(retrySchema)),
    markSent: (id) => call("notifications_mark_sent", { p_id: id }, z.boolean()),
    markFailed: (id, code, permanent) =>
      call(
        "notifications_mark_failed",
        { p_id: id, p_code: code, p_permanent: permanent },
        z.enum(["failed", "gave_up"]).nullable(),
      ),
    markObsolete: (id) => call("notifications_mark_obsolete", { p_id: id }, z.boolean()),
    subscriptionsFor: (userIds) =>
      call("notifications_subscriptions_for", { p_user_ids: userIds }, z.array(subscriptionSchema)),
    deleteSubscription: (id) => call("notifications_delete_subscription", { p_id: id }, z.boolean()),
    touchSubscription: (id) => call("notifications_touch_subscription", { p_id: id }, z.boolean()),
    purgeOldLog: () => call("notifications_purge_old_log", {}, z.number().int().nonnegative()),
  };
}
