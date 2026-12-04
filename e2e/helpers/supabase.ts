import { createClient } from "@supabase/supabase-js";

/**
 * Plain Supabase client against the LOCAL stack (env from scripts/with-local-supabase.sh), outside
 * any browser: for steps the app has no UI for yet, such as requesting an email change.
 */
export function localSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Run e2e tests with: bun run test:e2e (uses local Supabase).");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
