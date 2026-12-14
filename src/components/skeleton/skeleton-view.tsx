import type { ReactNode } from "react";
import { LoadingStatus } from "./loading-status";

/**
 * Wrapper of every route skeleton (task 015c). The placeholders are real elements with the page's
 * own classes, so they take the size of the content they stand for; `.skeleton[aria-busy="true"]`
 * scopes the bar styles. They are hidden from assistive tech and inert; the status announces the
 * loading once instead. `name` identifies the shape (data-skeleton) for tests and debugging.
 */
export function SkeletonView({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <LoadingStatus />
      <div className="skeleton" data-skeleton={name} aria-busy="true" aria-hidden="true" inert>
        {children}
      </div>
    </>
  );
}
