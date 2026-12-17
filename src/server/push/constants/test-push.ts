import { APP_NAME } from "@/constants/app";
import { ROUTES } from "@/constants/routes";
import type { PushPayload } from "../web-push";

/** The fixed test notification (Q13): no user data at all. */
export const TEST_PUSH_PAYLOAD: PushPayload = {
  title: APP_NAME,
  body: "Así se verán tus avisos.",
  url: ROUTES.dashboard,
  tag: "aviso-de-prueba",
};

/**
 * Overall budget for one test send (all devices in parallel, review F4). Each request also has its
 * own 10 s socket timeout (web-push.ts), and the Inicio page's maxDuration bounds the whole action.
 */
export const TEST_SEND_DEADLINE_MS = 15_000;
