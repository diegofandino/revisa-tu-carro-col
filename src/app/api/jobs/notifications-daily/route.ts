import { handleCronRequest } from "@/server/notifications/cron-route";

// Daily maintenance notifications (task 017d). Called by Vercel Schedules (`notifications-daily` in
// vercel.json, path target, GET) with `Authorization: Bearer <CRON_SECRET>`. The route is public: the
// handler checks the secret first and runs nothing without it. Only GET is exported, so any other
// method gets 405 from Next.js. GET route handlers are dynamic by default (Next.js 15+).
// The literal must match JOB_MAX_DURATION_SECONDS (Next.js reads segment config statically).
export const maxDuration = 60;

export function GET(request: Request): Promise<Response> {
  return handleCronRequest(request);
}
