import Link from "next/link";
import type { ReactNode } from "react";
import { APP_NAME } from "@/constants/app";
import { ROUTES } from "@/constants/routes";

/**
 * Brand bar, always dark: it sits behind the translucent iOS status bar, whose text is white.
 * When signed in, the account email sits under the brand (truncated visually, full text in the DOM),
 * so a session opened from someone else's link stands out.
 */
export function AppHeader({ email, children }: { email?: string | null; children?: ReactNode }) {
  return (
    <header className="app-header">
      <div className="app-header-identity">
        <Link href={ROUTES.home} className="app-header-brand">
          {APP_NAME}
        </Link>
        {email ? (
          <p className="app-header-email">
            <span className="visually-hidden">Cuenta: </span>
            {email}
          </p>
        ) : null}
      </div>
      {children}
    </header>
  );
}
