import "server-only";
import { createClient } from "@supabase/supabase-js";
import { publicEnv } from "@/lib/env";

/**
 * Supabase client that never reads or writes the browser's session cookies: whatever it signs in
 * stays in memory for this request only. Use it to inspect the result of a verification before
 * deciding whether to keep it. Create one per call.
 */
export function createIsolatedAuthClient() {
  const env = publicEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
