/**
 * Bounds of a push payload as the service worker shows it (public/sw.js MAX_TITLE / MAX_BODY; pinned
 * by message.test.ts). Text longer than this is cut by the worker, so the server builds within them.
 */
export const PUSH_TITLE_MAX = 80;
export const PUSH_BODY_MAX = 240;
