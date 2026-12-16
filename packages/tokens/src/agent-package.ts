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
