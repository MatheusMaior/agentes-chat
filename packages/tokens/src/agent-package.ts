import { HANDLE_END } from "./handle-end";
import type { AgentAppearance } from "./look";

/** The app receives a small receipt on the message. Full package text is only read when reviewing the file. */
export interface PackageAgent {
  name: string;
  handle: string;
  role: string;
  appearance: AgentAppearance;
  skills: string[];
}

/** A request only. Labels and preset URLs come from the server, never from a package author. */
export interface PackageMcp {
  connector?: string;
  url: string;
  label: string;
  why: string;
  agents: string[];
}

/**
 * A plugin the package asks for on one of its agents (ADR 0301, addendum of 2026-12-15): a request only. The plugin is
 * one of the server's own (`PLUGIN_IDS`, ADR 0280), installed after the package from the card, by its own flow.
 */
export interface PackagePlugin {
  plugin: string;
  /** The agent's handle in the package. */
  agent: string;
  why: string;
}

export interface PackageCard {
  kind: "agent_package";
  state: "pending" | "installed" | "declined" | "invalid";
  forUserId: string;
  sourceMessageId: string;
  fileId: string;
  version: number;
  digest: string;
  name: string;
  description: string;
  agents: PackageAgent[];
  mcps?: PackageMcp[];
  plugins?: PackagePlugin[];
  schedules: Omit<PackageDetails["routines"][number], "prompt">[];
  totals: { skills: number; pages: number; columns: number; tasks: number; routines: number; scripts: number };
  problem?: "archive" | "manifest" | "reference" | "files" | "limit" | "multiple";
  agentIds?: string[];
}

/**
 * What the sender chose in the review before installing (ADR 0301, addendum of 2026-12-17). Agents go by their handle
 * in the package, and skills, pages, tasks and routines by their place in it (the digest pins the package, so a place
 * names one item). Nothing chosen: everything, as the package came.
 */
export interface PackageChoices {
  /** The agents left out. At least one comes. */
  skip?: string[];
  /** What the sender changed on the agents that come. */
  edits?: Record<string, PackageAgentEdit>;
  /** The skills, pages, tasks and routines left out. */
  skills?: number[];
  pages?: number[];
  tasks?: number[];
  routines?: number[];
  /** The board left out, and its tasks with it. */
  noBoard?: boolean;
  /** Who talks to its agents. Left out: only the person who installs it. */
  audience?: { mode: "everyone" | "people" | "owner"; userIds: string[]; roleIds?: string[]; consultable?: boolean };
}

/** An agent as the sender changed it. Its @ is the one the review showed, or the next free one when someone took it in
 * the meantime. */
export interface PackageAgentEdit {
  name?: string;
  handle?: string;
  role?: string;
  instructions?: string;
}

/** Code and links, as the apps show them: an @ there stays as written. */
const CODE_OR_LINK = /```[\s\S]*?(?:```|$)|`[^`\n]+`|\[[^\]]*\]\([^)\s]*\)|https?:\/\/\S+/;
const MENTION = new RegExp(`${CODE_OR_LINK.source}|(^|[^\\w@./])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})${HANDLE_END}`, "g");

/**
 * A package's text with the @ of each agent whose handle changed (`renames`, package handle to new handle) moved to its
 * new one, in one pass, so two agents can trade handles. The same mention as a message's (`parseMentionHandles`), so an
 * email, a link or code keeps its words.
 */
export function renameMentions(text: string, renames: ReadonlyMap<string, string>): string {
  if (!renames.size || !text.includes("@")) return text;
  return text.replace(MENTION, (whole, before: string | undefined, handle: string | undefined) => {
    const to = handle === undefined ? undefined : renames.get(handle.toLowerCase());
    return to === undefined ? whole : `${before}@${to}`;
  });
}

export interface PackageDetails {
  agents: (PackageAgent & { instructions: string })[];
  mcps?: PackageMcp[];
  plugins?: PackagePlugin[];
  skills: {
    name: string;
    description: string;
    body: string;
    files: { path: string; size: number; script: boolean }[];
  }[];
  wiki: { title: string; folder: string; body: string }[];
  board?: {
    name: string;
    columns: { name: string; stage: "todo" | "in_progress" | "in_review" | "done" | "canceled" }[];
    tasks: { title: string; description: string; column: string; agent?: string }[];
  };
  routines: { name: string; agent: string; prompt: string; time: string; timezone: string; weekdays: string[] }[];
}
