import { createECDH } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { E2E_CRON_SECRET } from "./e2e/constants/cron";

const port = 3100;

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run e2e tests with: bun run test:e2e (uses local Supabase).`);
  return value;
}

/**
 * Throwaway VAPID pair for the e2e server only (task 017c), generated in memory on each run: the push
 * card needs a configured server, and e2e never sends a real push. Never written to disk or logged.
 */
function throwawayVapid() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const privateKey = ecdh.getPrivateKey();
  const padded = Buffer.concat([Buffer.alloc(32 - privateKey.length), privateKey]);
  return { publicKey: ecdh.getPublicKey().toString("base64url"), privateKey: padded.toString("base64url") };
}
const vapid = throwawayVapid();

export default defineConfig({
  testDir: "./e2e",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: { baseURL: `http://127.0.0.1:${port}` },
  projects: [{ name: "iphone-webkit", use: { ...devices["iPhone 15"] } }],
  webServer: {
    // Production build so headers/CSP match what users get.
    command: `bun run build && bun run start -- -p ${port}`,
    url: `http://127.0.0.1:${port}`,
    // Always a fresh server, so tests never run against a stale build.
    reuseExistingServer: false,
    timeout: 180_000,
    // Provided by scripts/with-local-supabase.sh (local Supabase stack only).
    env: {
      NEXT_PUBLIC_SUPABASE_URL: requiredEnv("NEXT_PUBLIC_SUPABASE_URL"),
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: requiredEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: "mailto:no-reply@example.test",
      // Obviously fake, e2e only (task 017d): the job route's auth gate. No job secret is set, so an
      // authorized call stops at `job_secret_missing` without touching the database.
      CRON_SECRET: E2E_CRON_SECRET,
    },
  },
});
