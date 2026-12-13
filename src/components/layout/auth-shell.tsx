import type { ReactNode } from "react";
import { AppHeader } from "@/components/layout/app-header";

/** Full-height screen (header + centered card) shared by the auth pages and the 404 page. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="auth-shell">
      <AppHeader />
      <main className="auth-main">
        <div className="auth-card">{children}</div>
      </main>
    </div>
  );
}
