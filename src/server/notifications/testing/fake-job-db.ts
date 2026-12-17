import type { DbErrorCode, DbResult, DuePage, DueRow, JobDb, ReserveInput, RetryRow, SubscriptionRow } from "../job-db";

export interface FakeLogRow extends ReserveInput {
  id: string;
  status: "pending" | "sent" | "failed" | "gave_up" | "obsolete";
  attempts: number;
  code: string | null;
}

/**
 * In-memory JobDb with the semantics the job relies on (unique key on reserve, marks only change
 * pending rows, third failure gives up). The real functions are covered by pgTAP and the integration
 * test; this fake checks the orchestration.
 */
export class FakeJobDb implements JobDb {
  rows: DueRow[] = [];
  subscriptions: SubscriptionRow[] = [];
  /** Invalid rows reported by every page (dropped by validation in the real JobDb). */
  invalidPerPage = 0;
  log = new Map<string, FakeLogRow>();
  /** Rows returned by the next claimRetries (they must exist in `log`). */
  claimable: string[] = [];
  /** Forced failures per method. */
  fail: Partial<Record<keyof JobDb, DbErrorCode>> = {};
  /** Thrown (not returned) by a method, to test unexpected errors. */
  throwIn: keyof JobDb | null = null;
  calls: [method: keyof JobDb, args: unknown[]][] = [];
  private nextId = 1;

  private record<T>(method: keyof JobDb, args: unknown[], run: () => T): Promise<DbResult<T>> {
    this.calls.push([method, args]);
    if (this.throwIn === method) return Promise.reject(new TypeError("boom with private detail"));
    const code = this.fail[method];
    if (code) return Promise.resolve({ ok: false, code });
    return Promise.resolve({ ok: true, value: run() });
  }

  callsOf(method: keyof JobDb): unknown[][] {
    return this.calls.filter(([m]) => m === method).map(([, args]) => args);
  }

  /** Adds a log row directly (as an earlier run would have). */
  seed(row: Omit<FakeLogRow, "id" | "code"> & { id?: string }): string {
    const id = row.id ?? `log-${this.nextId++}`;
    this.log.set(id, { ...row, id, code: null });
    return id;
  }

  dueInputs(limit: number, after: string | null) {
    return this.record("dueInputs", [limit, after], (): DuePage => {
      const vehicleIds = [...new Set(this.rows.map((r) => r.vehicle_id))]
        .sort()
        .filter((id) => after === null || id > after)
        .slice(0, limit);
      const rows = this.rows.filter((r) => vehicleIds.includes(r.vehicle_id));
      return {
        rows,
        invalid: this.invalidPerPage,
        vehicles: vehicleIds.length,
        lastVehicleId: vehicleIds.at(-1) ?? null,
      };
    });
  }

  reserve(input: ReserveInput) {
    return this.record("reserve", [input], () => {
      for (const row of this.log.values()) {
        if (row.subjectId === input.subjectId && row.stage === input.stage && row.cycleKey === input.cycleKey) {
          return null;
        }
      }
      const { userId, subjectId, stage, cycleKey } = input;
      return this.seed({ userId, subjectId, stage, cycleKey, status: "pending", attempts: 1 });
    });
  }

  claimRetries(limit: number) {
    return this.record("claimRetries", [limit], (): RetryRow[] => {
      const ids = this.claimable.splice(0);
      return ids.map((id) => {
        const row = this.log.get(id);
        if (!row) throw new Error(`unknown log row ${id}`);
        row.status = "pending";
        row.attempts += 1;
        return {
          id,
          user_id: row.userId,
          subject_id: row.subjectId,
          stage: row.stage,
          cycle_key: row.cycleKey,
          channel: "push",
          attempts: row.attempts,
        };
      });
    });
  }

  private mark(id: string, status: FakeLogRow["status"], code: string | null = null): boolean {
    const row = this.log.get(id);
    if (row?.status !== "pending") return false;
    row.status = status;
    row.code = code;
    return true;
  }

  markSent(id: string) {
    return this.record("markSent", [id], () => this.mark(id, "sent"));
  }

  markFailed(id: string, code: string, permanent: boolean) {
    return this.record("markFailed", [id, code, permanent], () => {
      const row = this.log.get(id);
      const status = permanent || (row?.attempts ?? 0) >= 3 ? "gave_up" : "failed";
      return this.mark(id, status, code) ? status : null;
    });
  }

  markObsolete(id: string) {
    return this.record("markObsolete", [id], () => this.mark(id, "obsolete"));
  }

  subscriptionsFor(userIds: string[]) {
    return this.record("subscriptionsFor", [userIds], () =>
      this.subscriptions.filter((s) => userIds.includes(s.user_id)),
    );
  }

  deleteSubscription(id: string) {
    return this.record("deleteSubscription", [id], () => {
      const before = this.subscriptions.length;
      this.subscriptions = this.subscriptions.filter((s) => s.id !== id);
      return this.subscriptions.length < before;
    });
  }

  touchSubscription(id: string) {
    return this.record("touchSubscription", [id], () => this.subscriptions.some((s) => s.id === id));
  }

  purgeOldLog() {
    return this.record("purgeOldLog", [], () => 0);
  }
}
