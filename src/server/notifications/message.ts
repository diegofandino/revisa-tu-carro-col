import { createHash } from "node:crypto";
import { ROUTES } from "@/constants/routes";
import type { NotificationStage } from "@/domain/notifications/types";
import { PUSH_BODY_MAX } from "@/server/push/constants/payload";
import type { PushPayload } from "@/server/push/web-push";
import { vehiclePath } from "@/server/vehicles/paths";
import { type Notice, noticeId } from "./notices";

/** Lines shown before "y N más"; the whole body also stays within PUSH_BODY_MAX (review F7). */
const MAX_LINES = 3;
/** Most urgent first. */
const STAGE_ORDER: Record<NotificationStage, number> = { overdue: 0, very_soon: 1, soon: 2, stale_km: 3 };

function daysLeft(days: number | null): string {
  if (days === null) return "vence pronto";
  if (days <= 0) return "vence hoy";
  if (days === 1) return "vence mañana";
  return `vence en ${days} días`;
}

const SEPARATOR = " — ";
const ELLIPSIS = "…";

/** What the notice is about, after the vehicle alias. */
function detail(n: Notice): string {
  if (n.stage === "stale_km") return "actualiza el kilometraje";
  const name = n.typeName ?? "Mantenimiento";
  if (n.stage === "overdue") return `${name}: vencido`;
  if (n.kind === "legal") return `${name}: ${daysLeft(n.remainingDays)}`;
  return `${name}: próximo`;
}

/** One line per notice: vehicle alias and maintenance name only (no plate, km history or email). */
export function noticeLine(n: Notice): string {
  return `${n.vehicleAlias}${SEPARATOR}${detail(n)}`;
}

/**
 * Cuts `text` to at most `max` UTF-16 units (the unit the service worker counts) with an ellipsis,
 * never splitting a character such as an emoji.
 */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max - ELLIPSIS.length) break;
    out += ch;
  }
  return out + ELLIPSIS;
}

/** The line within `max`: the alias is shortened first, so the stage text at the end survives. */
export function fitLine(n: Notice, max: number): string {
  const full = noticeLine(n);
  if (full.length <= max) return full;
  const end = `${SEPARATOR}${detail(n)}`;
  const aliasRoom = max - end.length;
  if (aliasRoom >= 2) return `${truncate(n.vehicleAlias, aliasRoom)}${end}`;
  return truncate(full, max);
}

function title(notices: readonly Notice[]): string {
  if (notices.length === 1 && notices[0].stage === "stale_km") return "Actualiza tu kilometraje";
  return notices.length === 1 ? "1 aviso de mantenimiento" : `${notices.length} avisos de mantenimiento`;
}

/**
 * Body of the grouped push, never longer than PUSH_BODY_MAX: at most MAX_LINES lines plus "y N más"
 * when items are left out; each line gets an even share of what is left, so short lines leave room
 * for longer ones.
 */
export function groupBody(sorted: readonly Notice[]): string {
  const shown = sorted.slice(0, MAX_LINES);
  const rest = sorted.length - shown.length;
  const suffix = rest > 0 ? `y ${rest} más` : null;
  let budget = PUSH_BODY_MAX - (suffix === null ? 0 : suffix.length + 1) - (shown.length - 1);
  const lines: string[] = [];
  shown.forEach((n, index) => {
    const line = fitLine(n, Math.floor(budget / (shown.length - index)));
    lines.push(line);
    budget -= line.length;
  });
  if (suffix !== null) lines.push(suffix);
  return lines.join("\n");
}

export function sortNotices(notices: readonly Notice[]): Notice[] {
  return [...notices].sort(
    (a, b) =>
      STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] ||
      a.vehicleAlias.localeCompare(b.vehicleAlias, "es") ||
      (a.typeName ?? "").localeCompare(b.typeName ?? "", "es"),
  );
}

/**
 * Push `Topic` header and notification tag for a group: a hash of its log keys (§3b duplicate guard),
 * so a resend of the same group replaces an undelivered or shown copy instead of stacking. Base64url,
 * 32 characters (the Web Push limit).
 */
export function groupTopic(notices: readonly Notice[]): string {
  const keys = notices.map(noticeId).sort().join("\n");
  return createHash("sha256").update(keys).digest("base64url").slice(0, 32);
}

/**
 * The single grouped push of one user for this run (task 017 Q16). Tap opens the vehicle when all
 * items are about one vehicle, otherwise Inicio.
 */
export function buildGroupPayload(notices: readonly Notice[]): PushPayload {
  if (notices.length === 0) throw new RangeError("Empty notification group");
  const sorted = sortNotices(notices);
  const vehicles = new Set(sorted.map((n) => n.vehicleId));
  const tag = groupTopic(sorted);
  return {
    title: title(sorted),
    body: groupBody(sorted),
    url: vehicles.size === 1 ? vehiclePath(sorted[0].vehicleId) : ROUTES.dashboard,
    tag,
  };
}
