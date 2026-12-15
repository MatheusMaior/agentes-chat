import type { TFunction } from "i18next";
import type { ArchiveChoices, ArchiveImpact } from "../api/types";
import { namesText } from "./format";

/** A group of the archive dialog whose takeover the person chooses. */
export type ArchiveGroup = "routines" | "tasks" | "channels";

/** The choices' value for nobody taking over ("Leave paused", "Leave unassigned", "Nobody"). */
export const ARCHIVE_NOBODY = "";

const SURFACE_NAMES: Record<string, string> = { telegram: "Telegram", whatsapp: "WhatsApp" };

/** A Telegram or WhatsApp plugin's brand name. */
export const surfaceName = (plugin: string) => SURFACE_NAMES[plugin] ?? plugin;

/** Whether anything depends on the agent: nothing does, and the dialog is today's short confirm. */
export const hasDependents = (i: ArchiveImpact) =>
  i.routines.count + i.widgets.count + i.tasks.count + i.channels.count + i.approvals.count + i.surfaces.length > 0;

/**
 * A group's choice before the person picks: the suggested agent, else nobody. `shown`: the agents the dialog lists (the
 * team as loaded), so one the screen can't show is never sent while its row reads "nobody".
 */
export const defaultTakeover = (i: ArchiveImpact, shown: readonly { id: string }[]) =>
  i.suggested && shown.some((a) => a.id === i.suggested) ? i.suggested : ARCHIVE_NOBODY;

/** What the archive call sends for the choices on screen. */
export const archiveChoices = (pick: (g: ArchiveGroup) => string): ArchiveChoices => {
  const of = (g: ArchiveGroup) => (pick(g) === ARCHIVE_NOBODY ? null : pick(g));
  return { routines: of("routines"), tasks: of("tasks"), channels: of("channels") };
};

/**
 * The line under each group's title in the archive dialog, web and phone alike: a few of its names (only what anyone in
 * the workspace may read), then "and N more"; undefined when it has none to show.
 */
export function archiveGroupText(t: TFunction, impact: ArchiveImpact) {
  const hash = (names: string[]) => names.map((n) => `#${n}`);
  const { leads, answers } = impact.channels;
  const boards = impact.widgets.boards;
  const items = impact.tasks.items.map((i) => `#${i.number} ${i.title}`);
  return {
    routines: namesText(t, impact.routines.names, 2, impact.routines.count),
    widgets: boards.length
      ? t("agentPage.archive.widgetsOn", { count: boards.length, boards: namesText(t, boards, 2) })
      : t("agentPage.archive.widgetsAny"),
    tasks: items.length ? namesText(t, items, 2, impact.tasks.count) : undefined,
    channels:
      leads.length && answers.length
        ? t("agentPage.archive.channelsBoth", {
            leads: namesText(t, hash(leads), 2),
            answers: namesText(t, hash(answers), 2),
          })
        : leads.length
          ? t("agentPage.archive.channelsLeads", { channels: namesText(t, hash(leads), 2) })
          : answers.length
            ? t("agentPage.archive.channelsAnswers", { channels: namesText(t, hash(answers), 2) })
            : undefined,
    approvals: t("agentPage.archive.approvalsText"),
    surfacesTitle: namesText(
      t,
      impact.surfaces.map((s) => surfaceName(s.plugin)),
      2,
    ),
    surfaces: t("agentPage.archive.surfacesText", {
      count: impact.surfaces.length,
      accounts: namesText(
        t,
        impact.surfaces.map((s) => s.account ?? surfaceName(s.plugin)),
        2,
      ),
    }),
  };
}
