import Link from "next/link";
import { redirect } from "next/navigation";
import { AppHeader } from "@/components/layout/app-header";
import { SettingsIcon } from "@/components/layout/settings-icon";
import { ROUTES } from "@/constants/routes";
import { getCurrentUser } from "@/server/auth/session";

/** Server-side gate for the whole dashboard (the proxy redirect is only a convenience). */
export default async function PanelLayout({ children }: LayoutProps<"/panel">) {
  const user = await getCurrentUser();
  if (!user) redirect(`${ROUTES.signIn}?next=${encodeURIComponent(ROUTES.dashboard)}`);

  return (
    <>
      {/* Task 017f (Q21): brand + email + gear; "Salir" lives in Ajustes → Cuenta. */}
      <AppHeader email={user.email}>
        <Link href={ROUTES.settings} className="btn-header" aria-label="Ajustes">
          <SettingsIcon />
          <span className="btn-header-label">Ajustes</span>
        </Link>
      </AppHeader>
      <main className="panel-main">{children}</main>
    </>
  );
}
