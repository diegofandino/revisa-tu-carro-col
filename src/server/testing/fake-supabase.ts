import type { SupabaseClient } from "@supabase/supabase-js";

/** What a PostgREST query resolves to (only the fields the repositories read). */
export interface FakeResult {
  data: unknown;
  error: unknown;
  count?: number | null;
}

export interface RecordedRpc {
  fn: string;
  args: unknown;
}

export interface RecordedQuery {
  table: string;
  calls: [method: string, args: unknown[]][];
}

/**
 * Minimal stand-in for the Supabase query builder in unit tests: every builder method is recorded
 * and chains; awaiting the query resolves to the next queued result for its table (or an empty one).
 * It checks how repositories build queries and handle results; RLS itself is covered by pgTAP.
 */
export function fakeSupabase(responses: Record<string, FakeResult[]> = {}) {
  const queries: RecordedQuery[] = [];
  const rpcs: RecordedRpc[] = [];
  const client = {
    /** Resolves to the next queued result under `rpc:<fn>` (or `{ data: null, error: null }`). */
    rpc(fn: string, args?: unknown) {
      rpcs.push({ fn, args });
      return Promise.resolve(responses[`rpc:${fn}`]?.shift() ?? { data: null, error: null });
    },
    from(table: string) {
      const query: RecordedQuery = { table, calls: [] };
      queries.push(query);
      const result = responses[table]?.shift() ?? { data: [], error: null, count: 0 };
      const builder: object = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === "then") {
              return (resolve: (r: FakeResult) => unknown, reject: (e: unknown) => unknown) =>
                Promise.resolve(result).then(resolve, reject);
            }
            return (...args: unknown[]) => {
              query.calls.push([String(prop), args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, queries, rpcs };
}

/** The arguments of each call to `method` in a recorded query. */
export function callsOf(query: RecordedQuery | undefined, method: string): unknown[][] {
  return (query?.calls ?? []).filter(([m]) => m === method).map(([, args]) => args);
}
