import { describe, expect, it, mock, spyOn } from "bun:test";

mock.module("server-only", () => ({}));
const { handleCronRequest } = await import("./cron-route");
const { cronSecret, isAuthorizedCronRequest } = await import("./cron-secret");

const SECRET = "fake-test-only-cron-secret-not-real-00000000";
const URL_ = "http://localhost/api/jobs/notifications-daily";

function setup(overrides: { secret?: string | null; job?: () => Promise<unknown> } = {}) {
  const lines: string[] = [];
  const job = mock(overrides.job ?? (async () => ({ status: "ok" })));
  const deps = {
    secret: () => (overrides.secret === undefined ? SECRET : overrides.secret),
    job,
    warn: (l: string) => lines.push(l),
    newRunId: () => "generated-run-id",
  };
  return { deps, job, lines };
}

const request = (authorization?: string, headers: Record<string, string> = {}) =>
  new Request(URL_, { headers: authorization === undefined ? headers : { authorization, ...headers } });

describe("handleCronRequest (CRON_SECRET gate)", () => {
  it("no Authorization header → 401, empty body, job not called", async () => {
    const { deps, job } = setup();
    const res = await handleCronRequest(request(), deps);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    expect(job).not.toHaveBeenCalled();
  });

  it("wrong secret, wrong scheme or a secret of another length → 401 without throwing", async () => {
    const { deps, job } = setup();
    for (const header of [
      `Bearer ${SECRET.slice(0, -1)}x`,
      `Bearer ${SECRET}extra`,
      "Bearer x",
      `Basic ${SECRET}`,
      SECRET,
      `bearer ${SECRET}`,
      "",
    ]) {
      const res = await handleCronRequest(request(header), deps);
      expect(res.status).toBe(401);
    }
    expect(job).not.toHaveBeenCalled();
  });

  it("missing CRON_SECRET → 401 with an empty body, logged as cron_secret_missing, job not called", async () => {
    const { deps, job, lines } = setup({ secret: null });
    const res = await handleCronRequest(request(`Bearer ${SECRET}`), deps);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    expect(lines).toEqual(["notifications/job: cron_secret_missing"]);
    expect(job).not.toHaveBeenCalled();
  });

  it("correct secret → job called once with a run id; 200", async () => {
    const { deps, job } = setup();
    const res = await handleCronRequest(request(`Bearer ${SECRET}`), deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(job.mock.calls).toEqual([[{ runId: "generated-run-id" }]] as never);
  });

  it("uses Vercel's request id when present", async () => {
    const { deps, job } = setup();
    await handleCronRequest(request(`Bearer ${SECRET}`, { "x-vercel-id": "cle1::abc-123" }), deps);
    expect(job.mock.calls).toEqual([[{ runId: "cle1::abc-123" }]] as never);
  });

  it("an unexpected error → 500 generic body and exactly one log line with the error name only (F6)", async () => {
    const { deps, lines } = setup({
      job: async () => {
        throw new TypeError("private detail https://web.push.apple.com/capability");
      },
    });
    const res = await handleCronRequest(request(`Bearer ${SECRET}`), deps);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("private");
    expect(lines).toEqual(["notifications/job: unexpected_typeerror"]);
  });

  it("an expected job failure (already logged by the job) adds no second line", async () => {
    const { NotificationsJobError } = await import("./scheduled");
    const { deps, lines } = setup({
      job: async () => {
        throw new NotificationsJobError("job_secret_missing");
      },
    });
    expect((await handleCronRequest(request(`Bearer ${SECRET}`), deps)).status).toBe(500);
    expect(lines).toEqual([]);
  });

  it("a thrown non-Error value is logged as unexpected_error", async () => {
    const { deps, lines } = setup({
      job: async () => {
        throw "string with data";
      },
    });
    await handleCronRequest(request(`Bearer ${SECRET}`), deps);
    expect(lines).toEqual(["notifications/job: unexpected_error"]);
  });

  it("defaults: reads CRON_SECRET from the environment and warns on the console", async () => {
    const saved = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await handleCronRequest(request(`Bearer ${SECRET}`));
      expect(res.status).toBe(401);
      expect(warn.mock.calls).toEqual([["notifications/job: cron_secret_missing"]]);
    } finally {
      warn.mockRestore();
      if (saved !== undefined) process.env.CRON_SECRET = saved;
    }
  });

  it("generates a run id when Vercel sends none", async () => {
    const { deps, job } = setup();
    await handleCronRequest(request(`Bearer ${SECRET}`), { ...deps, newRunId: undefined });
    const [[arg]] = job.mock.calls as unknown as [[{ runId: string }]];
    expect(arg.runId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("cronSecret / isAuthorizedCronRequest", () => {
  it("requires at least 32 characters", () => {
    expect(cronSecret({})).toBeNull();
    expect(cronSecret({ CRON_SECRET: "x".repeat(31) })).toBeNull();
    expect(cronSecret({ CRON_SECRET: "x".repeat(32) })).toBe("x".repeat(32));
  });

  it("compares the whole header in constant time on equal-length digests", () => {
    expect(isAuthorizedCronRequest(`Bearer ${SECRET}`, SECRET)).toBe(true);
    expect(isAuthorizedCronRequest(null, SECRET)).toBe(false);
    expect(isAuthorizedCronRequest(`Bearer ${SECRET} `, SECRET)).toBe(false);
    expect(isAuthorizedCronRequest("a".repeat(10_000), SECRET)).toBe(false);
  });
});

describe("route module", () => {
  it("exports only GET (other methods get 405 from Next.js) and maxDuration", async () => {
    const route = await import("@/app/api/jobs/notifications-daily/route");
    expect(Object.keys(route).sort()).toEqual(["GET", "maxDuration"]);
  });

  it("GET delegates to the guarded handler (no CRON_SECRET here → 401, nothing run)", async () => {
    const saved = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { GET } = await import("@/app/api/jobs/notifications-daily/route");
      expect((await GET(request(`Bearer ${SECRET}`))).status).toBe(401);
    } finally {
      warn.mockRestore();
      if (saved !== undefined) process.env.CRON_SECRET = saved;
    }
  });
});
