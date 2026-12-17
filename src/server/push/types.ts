/** Result of the push Server Actions: only what the card renders. */
export type PushActionResult =
  | {
      ok: true;
      message?: string;
      subscribed?: boolean;
      /** unsubscribe only: whether a row of the caller was deleted (false: none, e.g. another user's device). */
      removed?: boolean;
    }
  | { ok: false; message: string };
