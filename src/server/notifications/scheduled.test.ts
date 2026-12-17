import { describe, expect, it, mock, spyOn } from "bun:test";
import type { JobDb } from "./job-db";
import type { JobSummary, RunJobDeps } from "./run";

mock.module("server-only", () => ({}));
const { NotificationsJobError, runScheduledNotifications, safeRunId } = await import("./scheduled");

const SECRET = "fake-test-only-job-secret-not-real-000000";
const vapid = { subject: "mailto:no-reply@example.test", publicKey: "pub", privateKey: "priv" };
const fakeDb = {} as JobDb;

function deps(overrides: Record<string, unknown> = {}) {
  const lines: string[] = [];
  const createDb = mock((_secret: string) => fakeDb);
  const run = mock(async (_deps: RunJobDeps) => ({ status: "ok", reason: null }) as JobSummary);
  return {
    lines,
    createDb,
    run,
    value: {
      secret: () => SECRET,
      vapid: () => vapid,
      createDb,
      run,
      log: { info: (l: string) => lines.push(l), warn: (l: string) => lines.push(l) },
      ...overrides,
    },
  };
}

describe("runScheduledNotifications", () => {
  it("missing job secret: logs job_secret_missing, never touches the database, fails the execution", async () => {
    const d = deps({ secret: () => null });
    await expect(runScheduledNotifications({ runId: "e" }, d.value)).rejects.toBeInstanceOf(NotificationsJobError);
    expect(d.lines).toEqual(["notifications/job: job_secret_missing"]);
    expect(d.createDb).not.toHaveBeenCalled();
    expect(d.run).not.toHaveBeenCalled();
  });

  it("missing VAPID keys: logs vapid_missing and stops before reserving anything", async () => {
    const d = deps({ vapid: () => null });
    await expect(runScheduledNotifications({ runId: "e" }, d.value)).rejects.toThrow("vapid_missing");
    expect(d.lines).toEqual(["notifications/job: vapid_missing"]);
    expect(d.createDb).not.toHaveBeenCalled();
  });

  it("runs the job with the secret-bound database, the VAPID keys and a sanitized execution id", async () => {
    const d = deps();
    await runScheduledNotifications({ runId: "exec_01\nforged line" }, d.value);
    expect(d.createDb.mock.calls).toEqual([[SECRET]]);
    const args = d.run.mock.calls[0][0];
    expect(args.db).toBe(fakeDb);
    expect(args.vapid).toBe(vapid);
    expect(args.runId).toBe("exec_01forgedline");
  });

  it("a failed run fails the execution (500 in the schedule history) with a short reason", async () => {
    const d = deps({ run: async () => ({ status: "failed", reason: "job_secret_rejected" }) as JobSummary });
    await expect(runScheduledNotifications({ runId: "e" }, d.value)).rejects.toThrow("job_secret_rejected");
  });

  it("a partial run is not an execution failure", async () => {
    const d = deps({ run: async () => ({ status: "partial", reason: "time_budget" }) as JobSummary });
    expect(await runScheduledNotifications({ runId: "e" }, d.value)).toMatchObject({ status: "partial" });
  });
});

describe("runScheduledNotifications defaults", () => {
  it("logs to the console and builds the secret-bound database over a session-less client", async () => {
    // Local, obviously fake values: the client is only constructed, never called.
    const saved = {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL,
      key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    };
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??= "sb_publishable_EXAMPLE_NOT_A_REAL_KEY_000000";
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      await expect(runScheduledNotifications({ runId: "e" }, { secret: () => null })).rejects.toThrow(
        "job_secret_missing",
      );
      expect(warn.mock.calls).toEqual([["notifications/job: job_secret_missing"]]);
      let db: JobDb | undefined;
      await runScheduledNotifications(
        { runId: "e" },
        {
          secret: () => SECRET,
          vapid: () => vapid,
          run: async (d) => {
            db = d.db;
            d.log?.info("notifications/job: summary");
            return { status: "ok", reason: null } as JobSummary;
          },
        },
      );
      expect(typeof db?.reserve).toBe("function");
      expect(info.mock.calls).toEqual([["notifications/job: summary"]]);
    } finally {
      warn.mockRestore();
      info.mockRestore();
      if (saved.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      if (saved.key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    }
  });
});

describe("runScheduledNotifications client creation (F6)", () => {
  it("a throwing client factory is logged as db_client_unavailable and fails the run", async () => {
    const d = deps({
      createDb: () => {
        throw new Error("Invalid or missing public environment variables: NEXT_PUBLIC_SUPABASE_URL");
      },
    });
    await expect(runScheduledNotifications({ runId: "e" }, d.value)).rejects.toThrow("db_client_unavailable");
    expect(d.lines).toEqual(["notifications/job: db_client_unavailable"]);
    expect(d.run).not.toHaveBeenCalled();
  });
});

describe("safeRunId", () => {
  it("keeps a bounded, log-safe form", () => {
    expect(safeRunId("abc-123_X.y:z")).toBe("abc-123_X.y:z");
    expect(safeRunId("x".repeat(500))).toHaveLength(100);
    expect(safeRunId("\n\t ")).toBe("unknown");
  });
});
