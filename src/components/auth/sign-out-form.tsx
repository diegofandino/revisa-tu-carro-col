import { SubmitButton } from "@/components/forms/submit-button";
import { signOut } from "@/server/auth/actions";

/** Full-width "Salir" for auth pages (the panel header has its own compact button). */
export function SignOutForm() {
  return (
    <form action={signOut} className="auth-form">
      <SubmitButton pendingLabel="Saliendo…">Salir</SubmitButton>
    </form>
  );
}
