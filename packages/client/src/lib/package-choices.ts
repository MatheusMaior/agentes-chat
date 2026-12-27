import { type PackageAgentEdit, type PackageChoices, renameMentions } from "@agenteschat/tokens/agent-package";
import type { TFunction } from "i18next";
import type { AgentAudience, PackageCard, PackageDetails } from "../api/types";
import { audiencePatch } from "./audience";
import { formatBytes } from "./files";
import { formatWallTime, keepWhole } from "./format";
import { freeHandle, handleAfterRename } from "./new-agent";
import { timezoneName } from "./routines";

type PackageAgent = PackageCard["agents"][number];

/** What the sender changed on one of the package's agents. An emptied field goes back to what the package says. */
export interface AgentEdit {
  name?: string;
  role?: string;
  instructions?: string;
}

/**
 * The review's choices as the sender makes them, in both apps (ADR 0301, addendum of 2026-12-17): the agents left out
 * (by their handle in the package), what they changed on the others, and the items left out, each by its place in the
 * package. Everything starts in, as the package came.
 */
export interface PackageChoice {
  skip: string[];
  edits: Record<string, AgentEdit>;
  skills: number[];
  pages: number[];
  noBoard: boolean;
  tasks: number[];
  routines: number[];
  /** Who talks to its agents; unset, only the sender. */
  audience?: AgentAudience;
}

export const ALL_IN: PackageChoice = {
  skip: [],
  edits: {},
  skills: [],
  pages: [],
  noBoard: false,
  tasks: [],
  routines: [],
};

export interface AgentAs {
  name: string;
  role: string;
  handle: string;
}

/**
 * Each agent as it will be installed, by its handle in the package: its name and role as edited, its @ following its
 * name, and an @ already taken here, or by an agent before it in the package, the first free one (as the server does).
 * An agent left out takes no @, so one after it may take its own.
 */
export function agentsAs(agents: readonly PackageAgent[], choice: PackageChoice, taken: ReadonlySet<string>) {
  const used = new Set(taken);
  const as = new Map<string, AgentAs>();
  for (const agent of agents) {
    const edit = choice.edits[agent.handle] ?? {};
    const name = edit.name?.trim() || agent.name;
    const wanted = handleAfterRename(agent, name);
    const handle = used.has(wanted) ? freeHandle(wanted, used) : wanted;
    if (!choice.skip.includes(agent.handle)) used.add(handle);
    as.set(agent.handle, { name, role: edit.role?.trim() || agent.role, handle });
  }
  return as;
}

/** Package handle → new handle, for the agents that come whose @ changed: what moves in the package's texts. */
export function packageRenames(as: ReadonlyMap<string, AgentAs>, choice: PackageChoice) {
  return new Map(
    [...as].flatMap(([from, to]): [string, string][] =>
      from !== to.handle && !choice.skip.includes(from) ? [[from, to.handle]] : [],
    ),
  );
}

/** A text of the package as it will be written: the @ of each renamed agent moved to its new one. */
export { renameMentions };

/**
 * The package as it will be installed, for what the card shows: its agents renamed (one left out stays, for the card
 * to draw it out), and the connections and plugins asked for by the agents that come, by their new @.
 */
export function chosenPackage(card: PackageCard, choice: PackageChoice, taken: ReadonlySet<string>): PackageCard {
  const as = agentsAs(card.agents, choice, taken);
  const coming = (handle: string) => (choice.skip.includes(handle) ? undefined : as.get(handle)?.handle);
  return {
    ...card,
    agents: card.agents.map((agent) => ({ ...agent, ...as.get(agent.handle) })),
    ...(card.mcps && {
      mcps: card.mcps.flatMap((mcp) => {
        const agents = mcp.agents.flatMap((handle) => coming(handle) ?? []);
        return agents.length ? [{ ...mcp, agents }] : [];
      }),
    }),
    ...(card.plugins && {
      plugins: card.plugins.flatMap((request) => {
        const agent = coming(request.agent);
        return agent ? [{ ...request, agent }] : [];
      }),
    }),
  };
}

/**
 * What the server gets for the choices: only what differs from the package. Each changed agent's @ is the one the
 * review showed, so the install makes what the sender saw.
 */
export function packageChoices(card: PackageCard, choice: PackageChoice, taken: ReadonlySet<string>): PackageChoices {
  const as = agentsAs(card.agents, choice, taken);
  const edits: Record<string, PackageAgentEdit> = {};
  for (const agent of card.agents) {
    const now = as.get(agent.handle);
    if (!now || choice.skip.includes(agent.handle)) continue;
    const instructions = choice.edits[agent.handle]?.instructions?.trim();
    const edit: PackageAgentEdit = {
      ...(now.name !== agent.name && { name: now.name }),
      ...(now.handle !== agent.handle && { handle: now.handle }),
      ...(now.role !== agent.role && { role: now.role }),
      ...(instructions && { instructions }),
    };
    if (Object.keys(edit).length) edits[agent.handle] = edit;
  }
  return {
    ...(choice.skip.length > 0 && { skip: choice.skip }),
    ...(Object.keys(edits).length > 0 && { edits }),
    ...(choice.skills.length > 0 && { skills: choice.skills }),
    ...(choice.pages.length > 0 && { pages: choice.pages }),
    ...(choice.noBoard && { noBoard: true }),
    ...(choice.tasks.length > 0 && { tasks: choice.tasks }),
    ...(choice.routines.length > 0 && { routines: choice.routines }),
    ...(choice.audience && { audience: audiencePatch(choice.audience) }),
  };
}

const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

/**
 * When a package's routine runs, as the review says it ("Mon 9:00 AM · Brasília time"): its days, its time on the
 * named zone's clock, and the zone. The time never splits from its day across two lines.
 */
export function routineWhen(
  t: TFunction,
  locale: string,
  routine: Pick<PackageDetails["routines"][number], "weekdays" | "time" | "timezone">,
) {
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const days = routine.weekdays.length
    ? routine.weekdays.map((code) => weekday.format(new Date(Date.UTC(2024, 0, 1 + WEEKDAYS.indexOf(code))))).join(", ")
    : t("agentPackage.daily");
  const at = keepWhole(formatWallTime(locale, routine.time));
  return `${days}\u00a0${at} · ${timezoneName(routine.timezone, locale)}`;
}

/** A skill's whole text in the review: its body as it will be written, then each of its files with its size. */
export function skillText(locale: string, skill: PackageDetails["skills"][number], body: string) {
  return [body, ...skill.files.map((file) => `${file.path} · ${formatBytes(locale, file.size)}`)]
    .filter(Boolean)
    .join("\n\n");
}
