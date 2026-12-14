import { describe, expect, it, mock } from "bun:test";
import { callsOf, fakeSupabase } from "@/server/testing/fake-supabase";

mock.module("server-only", () => ({}));
const { getCurrentAccount } = await import("./current-account");

const USER = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("getCurrentAccount", () => {
  it("reads membership and entitlement in one query, ordered deterministically", async () => {
    const { client, queries } = fakeSupabase({
      account_members: [
        { data: { account_id: ACCOUNT, accounts: { account_entitlements: { vehicle_limit: 2 } } }, error: null },
      ],
    });
    expect(await getCurrentAccount(client, USER)).toEqual({ id: ACCOUNT, vehicleLimit: 2 });
    expect(queries.map((q) => q.table)).toEqual(["account_members"]);
    expect(callsOf(queries[0], "select")[0][0]).toBe("account_id, accounts(account_entitlements(vehicle_limit))");
    expect(callsOf(queries[0], "eq")).toEqual([["user_id", USER]]);
    expect(callsOf(queries[0], "order")).toEqual([
      ["created_at", { ascending: true }],
      ["account_id", { ascending: true }],
    ]);
    expect(callsOf(queries[0], "limit")).toEqual([[1]]);
  });

  it("is null when the user has no membership", async () => {
    const { client } = fakeSupabase({ account_members: [{ data: null, error: null }] });
    expect(await getCurrentAccount(client, USER)).toBeNull();
  });

  it("throws on a failed read instead of reporting no account", async () => {
    const { client } = fakeSupabase({ account_members: [{ data: null, error: { code: "PGRST000" } }] });
    await expect(getCurrentAccount(client, USER)).rejects.toThrow("Could not load account");
  });
});
