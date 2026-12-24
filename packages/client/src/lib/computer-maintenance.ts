import type { TFunction } from "i18next";
import type { ComputerMaintenance } from "../api/types";
import { durationText } from "./format";

/**
 * What we do to the workspace's own computer (ADR 0257), worded the same on the web, the desktop app and the phone:
 * a short label for its chip, one line with about when it is back, and what its tip opens (what is happening and
 * whether the agents wait, then about when it is done). Never sleep: a computer in standby has no maintenance (ADR 0161).
 */

const KINDS = ["moving", "restarting", "updating", "converting", "host_maintenance", "reconnecting"] as const;
type Kind = (typeof KINDS)[number] | "other";
const kindOf = (m: ComputerMaintenance): Kind =>
  (KINDS as readonly string[]).includes(m.kind) ? (m.kind as Kind) : "other";

/** What a machine, a device, an outage or a line says is done to it. */
export const maintenanceOf = (x: { maintenance?: ComputerMaintenance | null } | null | undefined) =>
  x?.maintenance ?? null;

/** `t` for a key built from a code: the keys exist, the type can't list them. */
const say = (t: TFunction, key: string, options?: Record<string, unknown>) =>
  (t as unknown as (key: string, options?: Record<string, unknown>) => string)(key, options);

/** "Restarting", "Moving servers": the chip's and the pill's word. */
export const maintenanceShort = (t: TFunction, m: ComputerMaintenance) =>
  say(t, `machines.maintenance.short.${kindOf(m)}`);

/** "Restarting… back in about 2 min", "Copying to a new server… it may be slower meanwhile". */
export function maintenanceLine(t: TFunction, m: ComputerMaintenance, now = new Date()) {
  const copying = m.kind === "moving" && m.detail === "copying";
  const what = say(t, `machines.maintenance.what.${copying ? "copying" : kindOf(m)}`);
  return t("machines.maintenance.line", { what, when: maintenanceWhen(t, m, now) });
}

/** "Acme's computer: Restarting… back in about 2 min". */
export const maintenanceNamed = (t: TFunction, m: ComputerMaintenance, computer: string, now = new Date()) =>
  t("machines.maintenance.named", { computer, line: maintenanceLine(t, m, now) });

/** "back in about 2 min", "back in a few minutes", "it may be slower meanwhile". */
export function maintenanceWhen(t: TFunction, m: ComputerMaintenance, now = new Date()) {
  const left = m.eta ? Date.parse(m.eta) - now.getTime() : null;
  if (!m.away)
    return left !== null && left > 0
      ? t("machines.maintenance.slowerFor", { time: durationText(t, left) })
      : t("machines.maintenance.slower");
  if (left === null) return t("machines.maintenance.backSoon");
  if (left <= 0) return t("machines.maintenance.late");
  return t("machines.maintenance.back", { time: durationText(t, left) });
}

/**
 * The tip's paragraphs, a blank line apart: what is happening and that the agents wait for it (or keep working), then
 * about when it is done ("ETA: 2 min"), when that is known.
 */
export function maintenanceDetails(t: TFunction, m: ComputerMaintenance, now = new Date()) {
  const what = m.away
    ? `machines.maintenance.tip.away.${m.detail === "unresponsive" ? "unresponsive" : kindOf(m)}`
    : `machines.maintenance.tip.working.${m.detail === "copying" ? "copying" : "other"}`;
  const left = m.eta ? Date.parse(m.eta) - now.getTime() : null;
  const eta =
    left === null
      ? null
      : left > 0
        ? t("machines.maintenance.tip.eta", { time: durationText(t, left) })
        : t("machines.maintenance.tip.late");
  return [say(t, what), ...(eta ? [eta] : [])];
}
