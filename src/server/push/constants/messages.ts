/** User-facing push messages (Spanish). Never include endpoints, provider errors or ids. */
export const PUSH_MESSAGES = {
  notConfigured: "Los avisos no están disponibles en este momento.",
  sessionEnded: "Tu sesión terminó. Vuelve a ingresar.",
  invalidSubscription: "Este dispositivo envió datos de avisos no válidos. Inténtalo de nuevo.",
  subscribed: "Avisos activados en este dispositivo.",
  unsubscribed: "Avisos desactivados en este dispositivo.",
  statusFailed: "No pudimos revisar los avisos de este dispositivo.",
  saveFailed: "No pudimos guardar los avisos. Inténtalo de nuevo.",
  noSubscription: "Activa los avisos en este dispositivo primero.",
  rateLimited: "Ya enviamos un aviso de prueba hace poco. Espera un minuto e inténtalo de nuevo.",
  testSent: "Enviamos el aviso de prueba. Puede tardar unos segundos en llegar.",
  testGone: "Este dispositivo ya no acepta avisos. Desactívalos y vuelve a activarlos.",
  testFailed: "No pudimos enviar el aviso de prueba. Inténtalo más tarde.",
} as const;
