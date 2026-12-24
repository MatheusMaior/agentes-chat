import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import type { ConnectWay, ExistingSignIn } from "@agenteschat/client/lib/no-ai";
import { type ProviderId, providerGuess } from "@agenteschat/client/lib/providers";
import type { WhoStart } from "@agenteschat/client/lib/who-uses";
import { useSyncExternalStore } from "react";
import { type FlowView, withQuery } from "./logic";

/*
 * "Conectar uma IA" (ADR 0061, addendum of 2026-12-21): the one flow that adds an AI, a pushed screen per question (which
 * AI, then that plan's sign-in or the API key), the system's back going one page back. What its pages share lives here,
 * one entry per flow, as the agent picker shares its pick (`dashboards/agent-pick.ts`): a route can't carry it. The
 * first page starts the flow from its address and ends it when it leaves the stack, which takes every page of the flow
 * over it along.
 */

/** What the flow was opened for: the address of its first page (`openConnectAi`, a notification's link). */
export interface ConnectAiAsk {
  /** The message answered once its agent has an AI. */
  from?: string;
  /** The key's maker a message named. */
  provider?: string;
  /** The agent to connect; with `add`, the one that starts checked in "Quem usa?". */
  agentId?: string;
  /** The step a message asked for (a plan or a key). */
  intent?: string;
  /** The plan it opens on. */
  plan?: string;
  /** Claude's hint: one more login of the account with this email, or the login signed in again. */
  email?: string;
  /** "1": opened because the workspace's computer just got ready. */
  ready?: string;
  /** "1": from the create-agent step, for the agent being made. */
  forNew?: string;
  /** One of the person's accounts, signed in again (a coding plan's: its new key). */
  again?: string;
  /** "1": "Adicionar IA", whoever waits for one: it ends asking who uses it. */
  add?: string;
  /** "1", with `add`: for nobody yet, one more account for an agent's order of use. */
  spare?: string;
  /** With `add`: the agents picked in "Mudar IA", by comma, whose screen the flow takes along as it ends. */
  ids?: string;
}

const ASK_KEYS = [
  "from",
  "provider",
  "agentId",
  "intent",
  "plan",
  "email",
  "ready",
  "forNew",
  "again",
  "add",
  "spare",
  "ids",
] as const;

/** Whether it adds an AI whoever waits for one, as the web's `addsAi`: asked for as such, a key, an agent being made. */
export const addsAi = (ask: ConnectAiAsk) =>
  ask.add === "1" || ask.spare === "1" || ask.forNew === "1" || ask.again !== undefined || ask.intent === "api_key";

/** The agents picked for it in a list. */
export const pickedFor = (ask: ConnectAiAsk): readonly string[] => (ask.ids ?? "").split(",").filter(Boolean);

/** Who starts checked in "Quem usa?" as it ends: nobody for a spare one, whom it was for, else the ones with no AI. */
export function startsWith(ask: ConnectAiAsk): WhoStart {
  if (ask.spare === "1") return "none";
  const ids = ask.agentId ? [ask.agentId] : pickedFor(ask);
  return ids.length > 0 ? ids : "idle";
}

/** The ask in a page's address, its empty and repeated values left out. */
export function askOf(params: Partial<Record<string, string | string[]>>): ConnectAiAsk {
  const ask: ConnectAiAsk = {};
  for (const key of ASK_KEYS) {
    const value = params[key];
    if (typeof value === "string" && value) ask[key] = value;
  }
  return ask;
}

/** The address of the flow's first page for `ask` (`openConnectAi`), empty values left out. */
export const connectAiStartHref = (ask: ConnectAiAsk = {}): string => withQuery("/connect-ai", { ...ask });

/** The API key being typed on the key's page, and whose it is. */
export interface KeyDraft {
  provider: ProviderId;
  /** "Outro provedor" (ADR 0146): the workspace's own endpoint, its own form. */
  custom: boolean;
  text: string;
}

/** Which of the four ways a flow opened (`connectWay`), and whom it is for: the one agent, or the team that waits. */
export interface Opened {
  way: ConnectWay;
  agentIds: readonly string[];
}

export interface ConnectAiFlow {
  ask: ConnectAiAsk;
  /** Decided once, as the agents and their AI load (connecting changes who waits); null until then. */
  opened: Opened | null;
  /** A row of what the person already has asked for one more sign-in of its account, on its plan's page. */
  login: ExistingSignIn | null;
  /** A plan's page waited for the computer: once it's ready, every plan's page says so. */
  waited: boolean;
  key: KeyDraft;
}

const flows = new Map<string, ConnectAiFlow>();
const listeners = new Set<() => void>();
let made = 0;

function emit() {
  for (const listener of listeners) listener();
}

/** A key the chat caught, for the next flow's key page: never in its address, which would carry the secret. */
let handedKey = "";

/** The next flow opens with `key` typed on its key's page (`openConnectAi` with the intent `api_key` follows). */
export function handKeyToConnectAi(key: string) {
  handedKey = key;
}

/** A new flow for its first page, the key's maker the ask named (or guessed); returns its id. */
export function startConnectAi(ask: ConnectAiAsk): string {
  made += 1;
  const id = `connect-${made}`;
  const text = handedKey;
  handedKey = "";
  flows.set(id, {
    ask,
    opened: null,
    login: null,
    waited: false,
    key: { provider: providerGuess(text || undefined, ask.provider), custom: ask.provider === CUSTOM_PROVIDER, text },
  });
  return id;
}

/** Changes what the pages share; nothing once the flow has ended. */
export function patchConnectAi(
  id: string,
  patch: Partial<ConnectAiFlow> | ((now: ConnectAiFlow) => Partial<ConnectAiFlow>),
) {
  const now = flows.get(id);
  if (!now) return;
  flows.set(id, { ...now, ...(typeof patch === "function" ? patch(now) : patch) });
  emit();
}

/** The flow left the stack (its first page went): what it shared goes. */
export function endConnectAi(id: string) {
  if (flows.delete(id)) emit();
}

export const connectAiNow = (id: string): ConnectAiFlow | null => flows.get(id) ?? null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useConnectAi(id: string): ConnectAiFlow | null {
  return useSyncExternalStore(subscribe, () => flows.get(id) ?? null);
}

/** A page past the first is pushed over the one before: `depth` counts the flow's pages under the back stack. */
export type PushedPage = Exclude<FlowView, { page: "home" }>;

/** The address of a page pushed inside the flow `id`, `depth` pages deep (the first page is 1). */
export const connectAiHref = (id: string, depth: number, view: PushedPage) =>
  `/connect-ai/${view.page}?s=${encodeURIComponent(id)}&d=${depth}${view.page === "plan" ? `&choice=${view.choice}` : ""}`;

/** The messages asked to be answered in this run of the app (`answerOnce`). */
const answering = new Set<string>();

/**
 * Has the agent answer the message a no-AI notice came from, once. A refused answer (the agent still has no AI) may be
 * asked again.
 */
export function answerOnce(messageId: string, send: (messageId: string) => Promise<unknown>) {
  if (answering.has(messageId)) return;
  answering.add(messageId);
  void send(messageId).catch(() => {
    answering.delete(messageId);
  });
}
