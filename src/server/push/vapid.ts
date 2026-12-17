import "server-only";
import { z } from "zod";

export interface VapidConfig {
  subject: string;
  publicKey: string;
  privateKey: string;
}

// Raw base64url without padding, as `web-push generate-vapid-keys` prints them: uncompressed P-256
// public key (65 bytes = 87 chars) and private scalar (32 bytes = 43 chars).
const vapidSchema = z.object({
  subject: z
    .string()
    .max(200)
    .regex(/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/),
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
  privateKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

/** The VAPID config, or null when any variable is missing or malformed (push is then off: fail safe). */
export function parseVapidConfig(source: Record<string, string | undefined>): VapidConfig | null {
  const result = vapidSchema.safeParse({
    subject: source.VAPID_SUBJECT,
    publicKey: source.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    privateKey: source.VAPID_PRIVATE_KEY,
  });
  return result.success ? result.data : null;
}

/** Read per call (cheap), so a missing variable never leaves a stale cached config behind. */
export function vapidConfig(): VapidConfig | null {
  return parseVapidConfig({
    VAPID_SUBJECT: process.env.VAPID_SUBJECT,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
  });
}

/** Public key for the browser, only when the server can also send (full config present). */
export function pushPublicKey(): string | null {
  return vapidConfig()?.publicKey ?? null;
}
