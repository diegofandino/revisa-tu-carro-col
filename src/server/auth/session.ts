import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { timed } from "@/server/timing/timed";

export interface CurrentUser {
  id: string;
  email: string | null;
}

/**
 * Verified user from the session JWT (`getClaims` validates it; never use `getSession` for this).
 * Memoized per request (React `cache`), so the dashboard layout and its page verify it once. Server
 * Actions run outside a render, where `cache` does not memoize: each call verifies again.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const supabase = await createClient();
  const { data, error } = await timed("auth", () => supabase.auth.getClaims());
  if (error || !data?.claims?.sub) return null;
  return { id: data.claims.sub, email: typeof data.claims.email === "string" ? data.claims.email : null };
});
