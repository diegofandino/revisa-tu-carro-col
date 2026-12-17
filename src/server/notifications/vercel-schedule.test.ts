import { describe, expect, it } from "bun:test";
import { JOB_ROUTE_PATH } from "./constants/job";

const root = `${import.meta.dir}/../../..`;

describe("vercel.json schedule (task 017d, Q18)", () => {
  it("calls the job route with GET every day at 09:00 Bogotá (path target + CRON_SECRET)", async () => {
    const config = await Bun.file(`${root}/vercel.json`).json();
    expect(config.schedules).toEqual({
      "notifications-daily": {
        schedule: "0 9 * * *",
        timezone: "America/Bogota",
        path: JOB_ROUTE_PATH,
        requestMethod: "GET",
      },
    });
    // No legacy cron for the same route (it would run twice) and no private-function trigger.
    expect(config.crons).toBeUndefined();
    expect(JSON.stringify(config)).not.toContain("experimentalTriggers");
    expect(config.regions).toEqual(["cle1"]);
  });

  it("the schedule path is the route file's path", async () => {
    expect(await Bun.file(`${root}/src/app${JOB_ROUTE_PATH}/route.ts`).exists()).toBe(true);
  });
});
