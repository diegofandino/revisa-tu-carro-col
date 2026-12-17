/** Heading ids of the Ajustes sections (task 017f); each section is a region named by its heading. */
export const SETTINGS_SECTION_IDS = {
  notifications: "ajustes-avisos",
  account: "ajustes-cuenta",
} as const;

/** What the daily job sends (017d stages and hour), shown under "Avisos". */
export const NOTIFICATIONS_EXPLAINER =
  "Te avisamos una vez por etapa: pronto, vence en 7 días, vencido. Revisamos cada día a las 9:00.";
