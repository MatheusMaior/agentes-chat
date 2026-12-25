import type { AgentProposal } from "@agenteschat/client";
import type { Level } from "@agenteschat/client/lib/access-levels";
import type { AiChoice } from "@agenteschat/client/lib/ai-choice";
import { BLANK_LOOK, ROLE_DEFAULTS } from "@agenteschat/client/lib/new-agent";
import type { TFunction } from "i18next";
import { useSyncExternalStore } from "react";
import { type FullLook, fullLook } from "./edit";
import { type NewAgentPick, roleOf, starterOf } from "./new-agent";
import { pickStore } from "./pick-store";

/**
 * "Criar agente" as screens on the stack, the list, its AI and apps, and the card pushed over them: the agent being made
 * lives here while they show, as a picker's choice does (`pick-store.ts`), since a route can't carry it. The flow's
 * first screen starts it and ends it when it goes away (made, or left); every step reads and writes the same draft, so
 * the system's back to the list and a tap on the same row again keep what was typed.
 */
export interface NewAgentDraft {
  /** One per flow: a first screen only ends its own. */
  id: number;
  /** Where the card starts: a row of the list, from scratch with `?what=`, or a proposal. */
  pick: NewAgentPick;
  /** The proposal it was opened from (ADR 0081), as it was when it opened: once created, the form stays on. */
  from: AgentProposal | null;
  /** A plan account just connected ("Criar um agente com este plano"): it thinks with that one. */
  accountId: string | null;
  /** The channel it was asked for (a channel's Adicionar): it stays picked whatever starting point is chosen. */
  asked: readonly string[];
  name: string;
  /** What it does, in its own voice: its bubble on the card, its first message, its setup's `hello` (ADR 0164). */
  what: string;
  look: FullLook;
  /** Its role, the line under its name (Função); null: its starting point's, or its proposal's. */
  role: string | null;
  instructions: string;
  /**
   * The connected apps it gets at once, at their levels (connection ids). Null: its starting point's, worked out from
   * what is connected as it loads; a change on the card writes them all.
   */
  apps: Record<string, Level> | null;
  /** The channels it joins: its role's and the asked one, or a proposal's (null: its role's, as they load). */
  channelIds: ReadonlySet<string> | null;
  /** My own mailboxes a proposal asked for, at its level (only a mailbox's owner gives an agent access to it). */
  mailLevels: Record<string, Level>;
  withRoutine: boolean;
  /** Whether it gets an email address of its own; null: what the workspace gives new agents. */
  email: boolean | null;
  /** Who thinks, chosen in "Quem pensa" (the one AI choice); null: what it starts on (ADR 0094). */
  aiPick: AiChoice | null;
  /** "Conectar uma IA" from the card: the choices before it opened, so a plan connected there is what it thinks with. */
  optionsBefore: ReadonlySet<string> | null;
  /** Something typed or changed on the card: leaving the flow asks first. */
  touched: boolean;
  /** Made (or the proposal refused): leaving no longer asks. */
  created: boolean;
}

/** What the flow's first screen starts from: its address, and what it read for a proposal. */
export interface NewAgentStart {
  /** An example of the empty Conversas: from scratch, with that sentence. */
  what: string;
  /** A free name for an agent started from `what`. */
  suggested: string;
  from: AgentProposal | null;
  channelId: string | null;
  accountId: string | null;
  /** A proposal's levels and my mailboxes it asked for, read for whoever reviews it. */
  levels: Record<string, Level>;
  mail: Record<string, Level>;
}

/** The words a starting point brings: its name, its voice and its instructions (`t` is the app's). */
export function pickWords(t: TFunction, pick: NewAgentPick) {
  const starter = starterOf(pick);
  if (starter)
    return {
      name: starter.name,
      what: t(`newAgent.hello.${starter.id}`),
      look: fullLook(starter.look),
      instructions: t(`newAgent.starters.${starter.id}.instructions`),
    };
  const role = roleOf(pick);
  if (role)
    return {
      name: t(`newAgent.roles.${role}.agent`),
      what: t(`newAgent.hello.${role}`),
      look: fullLook(ROLE_DEFAULTS[role].look),
      instructions: t(`newAgent.roles.${role}.instructions`),
    };
  return { name: "", what: "", look: fullLook(BLANK_LOOK), instructions: "" };
}

/** The draft a flow starts with: the list's (from scratch until a row is tapped), `?what=`'s card or a proposal's. */
export function newAgentDraft(start: NewAgentStart, id: number): NewAgentDraft {
  const proposed = start.from?.params.draft;
  const asked = start.channelId ? [start.channelId] : [];
  return {
    id,
    pick: proposed ? "proposal" : "zero",
    from: start.from,
    accountId: start.accountId,
    asked,
    name: proposed?.name ?? (start.what ? start.suggested : ""),
    // A proposal from before proposals said how the agent introduces itself: its role.
    what: proposed ? (proposed.hello ?? proposed.role) : start.what,
    look: fullLook(proposed?.appearance ?? BLANK_LOOK),
    role: null,
    instructions: proposed?.instructions ?? "",
    apps: proposed ? start.levels : null,
    channelIds: proposed ? new Set(proposed.channelIds) : null,
    mailLevels: start.mail,
    withRoutine: Boolean(proposed?.routine),
    email: null,
    aiPick: null,
    optionsBefore: null,
    touched: Boolean(start.what),
    created: false,
  };
}

/** Something typed or changed on the card: leaving now asks first. */
export const draftDirty = (d: NewAgentDraft) => !d.created && d.touched;

const store = pickStore<NewAgentDraft>();
let lastId = 0;
/** The first screen's guard: lets the flow's own leaving go without asking (`useUnsavedGuard`'s `leave`). */
let release: { id: number; go: () => void } | null = null;

export function startNewAgent(start: NewAgentStart): NewAgentDraft {
  lastId += 1;
  const draft = newAgentDraft(start, lastId);
  release = null;
  store.open(draft);
  return draft;
}

/** A change to the draft (nothing when no flow is open). */
export function editNewAgent(change: Partial<NewAgentDraft> | ((now: NewAgentDraft) => Partial<NewAgentDraft>)) {
  store.update((now) => ({ ...now, ...(typeof change === "function" ? change(now) : change) }));
}

/**
 * A row of the list: its card as the starting point brings it. The same row again keeps what was typed on its card;
 * another starts over from its own words, keeping where it was asked from.
 */
export function pickNewAgent(pick: NewAgentPick, words: ReturnType<typeof pickWords>) {
  editNewAgent((now) =>
    now.pick === pick && now.touched
      ? {}
      : {
          pick,
          ...words,
          role: null,
          apps: null,
          channelIds: null,
          touched: false,
        },
  );
}

/** The first screen went away: its flow ends (a newer one stays). */
export function endNewAgent(id: number) {
  if (store.now()?.id !== id) return;
  release = null;
  store.close();
}

/** Kept by the first screen while it shows: how the screen that finishes lets the leaving go. */
export function holdNewAgentRelease(id: number, go: () => void) {
  release = { id, go };
}

/** Made, imported or refused: the screens leave without asking, from whichever one it happened on. */
export function finishNewAgent() {
  const now = store.now();
  if (!now) return;
  if (release?.id === now.id) release.go();
  store.update((d) => ({ ...d, created: true }));
}

export const newAgentNow = store.now;

export function useNewAgent(): NewAgentDraft | null {
  return useSyncExternalStore(store.subscribe, store.now);
}
