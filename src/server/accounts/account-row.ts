export interface CurrentAccount {
  id: string;
  vehicleLimit: number;
}

type One<T> = T | T[] | null | undefined;

/** Membership row with its entitlement embedded through the account (one PostgREST query). */
export interface MembershipRow {
  account_id: string;
  accounts: One<{ account_entitlements: One<{ vehicle_limit: number }> }>;
}

const first = <T>(value: One<T>): T | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null));

/** No readable entitlement means no vehicle allowance (limit 0), as before the merge into one query. */
export function toCurrentAccount(row: MembershipRow | null): CurrentAccount | null {
  if (!row) return null;
  const entitlement = first(first(row.accounts)?.account_entitlements);
  return { id: row.account_id, vehicleLimit: entitlement?.vehicle_limit ?? 0 };
}
