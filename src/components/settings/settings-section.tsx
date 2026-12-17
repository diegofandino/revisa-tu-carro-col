import type { ReactNode, Ref } from "react";

interface SettingsSectionProps {
  /** Unique id for the heading (the section is a named region through it). */
  id: string;
  title: string;
  /** One line under the title explaining the section. */
  description?: ReactNode;
  /** Lets a client section move focus to its heading after a state change. */
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}

/**
 * One section of Ajustes (task 017f): a named region with an h2. New sections (e.g. Apariencia) are
 * one more of these on the page, nothing else to change.
 */
export function SettingsSection({ id, title, description, headingRef, children }: SettingsSectionProps) {
  return (
    <section className="settings-section" aria-labelledby={id}>
      <h2 id={id} className="section-title" ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
        {title}
      </h2>
      {description ? <p className="settings-section-lead">{description}</p> : null}
      {children}
    </section>
  );
}
