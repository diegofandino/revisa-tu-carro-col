import "server-only";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { ROUTES } from "@/constants/routes";
import { createClient } from "@/lib/supabase/server";
import { uuidSchema } from "@/lib/validation/vehicle";
import { getCurrentAccount } from "@/server/accounts/current-account";
import { getCurrentUser } from "@/server/auth/session";
import { getVehicle } from "@/server/repositories/vehicles";
import { timed } from "@/server/timing/timed";

/**
 * Session + Supabase client for dashboard pages. Memoized per request (React `cache`): the layout,
 * the page and loadVehicleOr404 share one session check and one client.
 */
export const loadDashboardContext = cache(async () => {
  const user = await getCurrentUser();
  if (!user) redirect(ROUTES.signIn);
  const supabase = await createClient();
  return { user, supabase };
});

/** The current user's account (plan limit), memoized per request. Only pages that need it load it. */
export const loadCurrentAccount = cache(async () => {
  const { user, supabase } = await loadDashboardContext();
  return getCurrentAccount(supabase, user.id);
});

/**
 * A vehicle of the current account, or 404 (also for malformed ids and other accounts' vehicles).
 * Memoized per request (React `cache`): the vehicle layout and its page share one query. Every page
 * still calls it, so authorization never depends on the layout.
 */
export const loadVehicleOr404 = cache(async (id: string) => {
  if (!uuidSchema.safeParse(id).success) notFound();
  const { supabase } = await loadDashboardContext();
  const vehicle = await timed("vehicle", () => getVehicle(supabase, id));
  if (!vehicle) notFound();
  return vehicle;
});
