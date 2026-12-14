import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { timed } from "@/server/timing/timed";
import { type CurrentAccount, type MembershipRow, toCurrentAccount } from "./account-row";

/**
 * The signed-in user's account (one per user in the MVP). Resolved on the server from the session;
 * never taken from client input. Membership and entitlement come in one query (embedded through
 * the account); RLS applies to each table, so only the caller's own rows are returned.
 */
export function getCurrentAccount(supabase: SupabaseClient, userId: string): Promise<CurrentAccount | null> {
  return timed("account", async () => {
    const { data, error } = await supabase
      .from("account_members")
      .select("account_id, accounts(account_entitlements(vehicle_limit))")
      .eq("user_id", userId)
      .order("created_at", { ascending: true })
      // Deterministic choice if two memberships share created_at (future shared accounts).
      .order("account_id", { ascending: true })
      .limit(1)
      .maybeSingle<MembershipRow>();
    // A failed read is an error, not "no account": callers must not treat it as an empty plan.
    if (error) throw new Error("Could not load account");
    return toCurrentAccount(data);
  });
}
