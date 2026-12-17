import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callsOf, type FakeResult, fakeSupabase } from "@/server/testing/fake-supabase";

/**
 * signOut(formData) (task 017c, review F2): deletes the caller's own push row for the endpoint the
 * browser sends, then always signs out and redirects. Session and client mocked at the boundary.
 */
mock.module("server-only", () => ({}));

class RedirectSignal extends Error {
  constructor(public to: string) {
    super("NEXT_REDIRECT");
  }
}
mock.module("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectSignal(to);
  },
}));

const USER = "11111111-1111-4111-8111-111111111111";
const ENDPOINT = "https://web.push.apple.com/fake-device";
let client: SupabaseClient;
let fake: ReturnType<typeof fakeSupabase>;
let claims: { sub: string } | null;
const signOutCalls: unknown[] = [];

function setup(responses: Record<string, FakeResult[]> = {}) {
  fake = fakeSupabase(responses);
  client = Object.assign(fake.client, {
    auth: {
      getClaims: async () => ({ data: claims ? { claims } : null, error: null }),
      signOut: async (options: unknown) => {
        signOutCalls.push(options);
        return { error: null };
      },
    },
  }) as unknown as SupabaseClient;
}
mock.module("@/lib/supabase/server", () => ({ createClient: async () => client }));

const { signOut } = await import("./actions");
const { PUSH_ENDPOINT_FIELD } = await import("./constants/sign-out");

const form = (endpoint?: string) => {
  const data = new FormData();
  if (endpoint !== undefined) data.set(PUSH_ENDPOINT_FIELD, endpoint);
  return data;
};

async function run(data?: FormData) {
  try {
    await signOut(data);
  } catch (error) {
    if (error instanceof RedirectSignal) return error.to;
    throw error;
  }
  return null;
}

beforeEach(() => {
  claims = { sub: USER };
  signOutCalls.length = 0;
  setup();
});

describe("signOut(formData)", () => {
  it("a valid endpoint deletes the caller's own row (user_id = claims sub), then signs out", async () => {
    setup({ push_subscriptions: [{ data: [{ id: "row" }], error: null }] });
    expect(await run(form(ENDPOINT))).toBe("/ingresar");
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].table).toBe("push_subscriptions");
    expect(callsOf(fake.queries[0], "delete")).toHaveLength(1);
    expect(callsOf(fake.queries[0], "eq")).toEqual([
      ["user_id", USER],
      ["endpoint", ENDPOINT],
    ]);
    expect(signOutCalls).toEqual([{ scope: "local" }]);
  });

  it.each([
    ["no form data", undefined],
    ["no endpoint field", form()],
    ["an empty endpoint", form("")],
    ["an endpoint outside the allowlist", form("https://evil.example/x")],
    ["an oversized endpoint", form(`${ENDPOINT}/${"a".repeat(1000)}`)],
  ])("%s: no delete, still signs out", async (_label, data) => {
    expect(await run(data)).toBe("/ingresar");
    expect(fake.queries).toHaveLength(0);
    expect(signOutCalls).toHaveLength(1);
  });

  it("no claims (session already gone): no delete, still signs out", async () => {
    claims = null;
    expect(await run(form(ENDPOINT))).toBe("/ingresar");
    expect(fake.queries).toHaveLength(0);
    expect(signOutCalls).toHaveLength(1);
  });

  it("a delete error is logged without details and sign-out still happens", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    setup({ push_subscriptions: [{ data: null, error: { code: "XX000", message: "boom" } }] });
    expect(await run(form(ENDPOINT))).toBe("/ingresar");
    expect(signOutCalls).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith("auth/sign-out: could not delete this device's push subscription");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("web.push.apple.com");
    warn.mockRestore();
  });
});
