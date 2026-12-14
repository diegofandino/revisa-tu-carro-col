import Link from "next/link";
import type { FormLink } from "@/server/forms/form-state";

interface MessageState {
  status: "idle" | "error" | "success";
  message?: string;
  link?: FormLink;
}

/** Persistent polite live region: its text changes are announced; it is never re-mounted. */
export function FormMessage({ state }: { state: MessageState }) {
  const tone = state.status === "error" ? "form-message form-message-error" : "form-message form-message-success";
  return (
    <div aria-live="polite" aria-atomic="true">
      {state.message ? (
        <div className={tone}>
          <p>
            <span aria-hidden="true">{state.status === "error" ? "⚠︎ " : "✓ "}</span>
            {state.message}
          </p>
          {state.link ? (
            <Link href={state.link.href} className="form-message-link">
              {state.link.label}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
