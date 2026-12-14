import { describe, expect, it } from "bun:test";
import { toCurrentAccount } from "./account-row";

const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("toCurrentAccount", () => {
  it("is null without a membership", () => {
    expect(toCurrentAccount(null)).toBeNull();
  });

  it("reads the embedded entitlement (object or one-element array)", () => {
    expect(toCurrentAccount({ account_id: ACCOUNT, accounts: { account_entitlements: { vehicle_limit: 3 } } })).toEqual(
      { id: ACCOUNT, vehicleLimit: 3 },
    );
    expect(
      toCurrentAccount({ account_id: ACCOUNT, accounts: [{ account_entitlements: [{ vehicle_limit: 2 }] }] }),
    ).toEqual({ id: ACCOUNT, vehicleLimit: 2 });
  });

  it("falls back to a limit of 0 when the account or entitlement is not readable", () => {
    expect(toCurrentAccount({ account_id: ACCOUNT, accounts: null })).toEqual({ id: ACCOUNT, vehicleLimit: 0 });
    expect(toCurrentAccount({ account_id: ACCOUNT, accounts: { account_entitlements: null } })).toEqual({
      id: ACCOUNT,
      vehicleLimit: 0,
    });
    expect(toCurrentAccount({ account_id: ACCOUNT, accounts: [{ account_entitlements: [] }] })).toEqual({
      id: ACCOUNT,
      vehicleLimit: 0,
    });
    expect(toCurrentAccount({ account_id: ACCOUNT, accounts: [] })).toEqual({ id: ACCOUNT, vehicleLimit: 0 });
  });
});
