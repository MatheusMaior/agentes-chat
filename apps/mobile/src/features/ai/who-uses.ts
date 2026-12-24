import type { Credential, MachineAccountKind } from "@agenteschat/client";
import { ACCOUNT_KINDS } from "@agenteschat/client/lib/ai-accounts";
import type { SavedKey } from "@agenteschat/client/lib/right-hand";
import type { AiSource, WhoStart } from "@agenteschat/client/lib/who-uses";
import { withQuery } from "./logic";

/*
 * "Quem usa?" (`WhoUses.tsx`) in an address: which AI the list is about, the agents that start checked, and what adding
 * that AI left to say. Never an account's name or its email. Pure.
 */

/** What the address of "Quem usa?" says (`/who-uses`). */
export interface WhoUsesParams {
  account?: string;
  key?: string;
  /** With `kind`: the sign-in a computer already had. */
  machineId?: string;
  kind?: string;
  /** The agents it was opened for, by comma. */
  ids?: string;
  /** "1", with no `ids`: the agents with no AI. */
  idle?: string;
  /** "1": the AI was just added, and the list ends that (`WhoAdded`). */
  added?: string;
  from?: string;
  said?: string;
}

/**
 * What saving a key left to say (`keyResult`): the workspace had it already, its maker didn't answer the test, every
 * agent without an AI of its own thinks with it.
 */
const KEY_SAID = ["reused", "unchecked", "all"] as const;
export type KeySaid = (typeof KEY_SAID)[number];

/** "Quem usa?" as the end of adding an AI. */
export interface WhoAdded {
  /** The message answered once its agent has the AI. */
  from?: string | undefined;
  /** What saving its key left to say. */
  said?: readonly KeySaid[];
}

/** `outcome`: whom the key reaches by itself; null when moving anyone onto it failed, which said why. */
export function keySaid(key: Pick<Credential, "reused" | "check">, outcome: SavedKey | null): KeySaid[] {
  const is: Record<KeySaid, boolean> = {
    reused: key.reused === true,
    unchecked: key.check === "unchecked",
    all: outcome !== null && outcome.kind !== "other",
  };
  return KEY_SAID.filter((s) => is[s]);
}

/**
 * The address of "Quem usa?" for an account, an API key or a computer's own sign-in: who starts checked, and `added`
 * when it ends adding that AI.
 */
export const whoUsesHref = (source: AiSource, start: WhoStart = "none", added?: WhoAdded) =>
  withQuery("/who-uses", {
    ...("own" in source ? source.own : source),
    ...(start === "idle" ? { idle: "1" } : start === "none" ? {} : { ids: start.join(",") }),
    ...(added ? { added: "1", from: added.from, said: added.said?.join(",") } : {}),
  });

const listOf = (value: string | undefined) => (value ?? "").split(",").filter(Boolean);

/** Who starts checked: the agents it was opened for, else those with no AI, else nobody new. */
export function whoStartOf(p: WhoUsesParams): WhoStart {
  const ids = listOf(p.ids);
  return ids.length > 0 ? ids : p.idle === "1" ? "idle" : "none";
}

/** What adding the AI left to do and to say; null over an AI that was already there. */
export function whoAddedOf(p: WhoUsesParams): WhoAdded | null {
  if (p.added !== "1") return null;
  const said = listOf(p.said);
  return { ...(p.from ? { from: p.from } : {}), said: KEY_SAID.filter((s) => said.includes(s)) };
}

/** The AI an address names; null when it names none. */
export function whoSourceOf(p: WhoUsesParams): AiSource | null {
  if (p.account) return { account: p.account };
  if (p.key) return { key: p.key };
  const kind = ACCOUNT_KINDS.find((k): k is MachineAccountKind => k === p.kind);
  return p.machineId && kind ? { own: { machineId: p.machineId, kind } } : null;
}
