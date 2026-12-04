import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ConfirmLinkForm } from "@/components/auth/confirm-link-form";
import { APP_NAME } from "@/constants/app";
import { ROUTES } from "@/constants/routes";
import { type ConfirmLinkType, parseConfirmParams } from "@/lib/validation/auth-confirm";

export const metadata: Metadata = {
  title: `Confirmar enlace | ${APP_NAME}`,
  // The URL carries a one-time token: keep it out of referrers and search indexes.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const LEADS: Record<ConfirmLinkType, string> = {
  email: "Toca Continuar para confirmar tu correo e ingresar.",
  signup: "Toca Continuar para confirmar tu correo e ingresar.",
  recovery: "Toca Continuar para elegir una nueva contraseña.",
};

/**
 * Landing page of the email links (token_hash flow). GET only renders: the token is verified by
 * the "Continuar" Server Action, so link scanners and prefetchers cannot consume it. The session
 * check lives only in that action (it needs the verification result to know whose link it is).
 */
export default async function ConfirmLinkPage({ searchParams }: PageProps<"/auth/confirm">) {
  const params = await searchParams;
  const link = parseConfirmParams({ tokenHash: params.token_hash, type: params.type, next: params.next });
  // Fixed, non-reflective error code: never put provider messages in the URL.
  if (!link) redirect(`${ROUTES.signIn}?error=enlace`);

  return (
    <>
      <h1 className="auth-title">Confirmar enlace</h1>
      <p className="auth-lead">{LEADS[link.type]}</p>
      <ConfirmLinkForm link={link} />
    </>
  );
}
