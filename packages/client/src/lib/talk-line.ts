import { listParts } from "@agenteschat/i18n/format";
import type { TFunction } from "i18next";
import type { WorkView } from "../api/types";
import {
  type ConsultPair,
  type ConsultPairItem,
  foldsAway,
  handOffOf,
  pairItemOf,
  type TalkMention,
} from "./consult-group";
import { approvalWaitsOn } from "./long-work";
import { plainLines } from "./markdown";
import { consultationOfNotice } from "./notices";

/**
 * One agent asking another, drawn the same way wherever it shows (a reply's questions, a hand-off under the reply that
 * handed it, another agent's request or channel @mention in a DM, an answer far from its reply, a mention passed on by
 * direct message): "[face] Theo ⇄ [face] Atlas", centred, with no subject, place, time or preview. The arrows carry the
 * state while it isn't done (colour, and a pulse at work); its words are the arrows' tip and label. The web's
 * `AgentTalkLine` and the phone's draw it; a click opens the two agents' conversation (a mention: where it was written).
 */

export type AgentTalkTone = "working" | "waiting" | "failed";

export interface AgentTalkState {
  key: string;
  values?: { done: number; total: number };
  /** `working`: the agent's colour; `waiting`: amber, it waits on the reader; `failed`: red. */
  tone: AgentTalkTone;
}

/** The pair's word as the line says it: none once it came back. */
export function talkStateOfPair(pair: Pick<ConsultPair, "word" | "tone">): AgentTalkState | null {
  if (!pair.word || pair.tone === null) return null;
  const tone: AgentTalkTone = pair.tone === "you" ? "waiting" : pair.tone === "bad" ? "failed" : "working";
  return { key: pair.word.key, ...(pair.word.values ? { values: pair.word.values } : {}), tone };
}

/** A handed work's word, said only until it is done. `meId`: the reader, whose own approval or answer turns it amber. */
export function talkStateOfWork(
  w: Pick<WorkView, "status" | "state" | "requestedByUserId" | "question" | "approval">,
  meId: string | null,
): AgentTalkState | null {
  if (w.status === "done") return null;
  if (w.status === "failed") return { key: "chat.consultPair.notFinished", tone: "failed" };
  if (w.status === "canceled") return { key: "chat.consultPair.stopped", tone: "failed" };
  if (w.status === "queued" || w.state === "queued" || w.state === "agents_paused")
    return { key: "chat.consultPair.queued", tone: "working" };
  const mine = Boolean(meId && w.requestedByUserId === meId);
  if (w.state === "waiting_approval")
    return approvalWaitsOn(w, meId)
      ? { key: "chat.consultPair.waitingYourApproval", tone: "waiting" }
      : { key: "chat.consultPair.waitingApproval", tone: "working" };
  if (w.state === "waiting_input") {
    const forMe = w.question?.requestedForUserId ? w.question.requestedForUserId === meId : mine;
    return forMe
      ? { key: "chat.consultPair.waitingYourAnswer", tone: "waiting" }
      : { key: "chat.consultPair.waitingInput", tone: "working" };
  }
  if (w.state === "waiting_computer") return { key: "chat.consultPair.waitingComputer", tone: "working" };
  return { key: "chat.consultPair.working", tone: "working" };
}

/** A conversation row that is one agent asking another: another agent's request here, or an answer with its question. */
export interface TalkNotice {
  askerId: string;
  askedId: string;
  item: ConsultPairItem & { agentId: string };
  /** Another agent's request in the DM of the agent it went to: nothing about its state until it ends. */
  handed: boolean;
  /** An @mention in a channel that woke the agent: the line opens it there, and folds with no other. */
  mention?: TalkMention;
}

export function talkNoticeOf(meta: Record<string, unknown> | undefined): TalkNotice | null {
  const handed = handOffOf(meta);
  if (handed)
    return {
      askerId: handed.askerId,
      askedId: handed.item.consultedAgentId,
      item: { ...handed.item, agentId: handed.askerId },
      handed: true,
      ...(handed.mention ? { mention: handed.mention } : {}),
    };
  const answered = consultationOfNotice(meta);
  if (answered)
    return {
      askerId: answered.askerId,
      askedId: answered.consultation.agentId,
      item: { ...pairItemOf(answered.consultation), agentId: answered.askerId },
      handed: false,
    };
  return null;
}

/**
 * One side of the line as people say a list in `locale` ("Theo e Iris", "Theo, Iris e mais 2"), so each agent's face
 * can stand right before its own name: an agent where its name goes, the list's own words between. The first `max`
 * agents are named, the rest are `more(count)`.
 */
export function talkSideParts(
  locale: string,
  ids: readonly string[],
  more: (count: number) => string,
  max = 2,
): ({ agentId: string } | string)[] {
  const shown = ids.slice(0, max);
  const rest = ids.length - shown.length;
  const items = rest > 0 ? [...shown, more(rest)] : shown;
  let next = 0;
  return listParts(locale, items).map((p) => {
    if (p.type !== "element") return p.value;
    const at = next++;
    return at < shown.length ? { agentId: shown[at] as string } : p.value;
  });
}

/** Each agent once, in the order first seen. */
const unique = (ids: readonly string[]) => [...new Set(ids)];

/**
 * Talk rows next to each other with one agent in common on the same side fold into one line: "Theo and Iris ⇄
 * Atlas", "Theo ⇄ Atlas and Iris". Another talk between the same two joins it once the earlier one was answered
 * (`foldsAway`: the line says the newest), and is another line otherwise. `rows`: the rows as drawn, in order (any
 * other row between two breaks the run). The line is in the newest row's place, so the row already there stays put as
 * an earlier one folds into it.
 * An @mention's row joins no fold, but a closed one right before another line between the same two agents (a hand-off,
 * a later mention) folds away into it: a run that mentioned an agent and then handed it something, or two agents
 * mentioning each other back and forth in a channel, draw one line.
 * `groups`: by the last row's id, every talk row it stands for (two or more), oldest first; `folded`: the ids that
 * draw nothing.
 */
export function talkFolds(rows: readonly { id: string; meta?: Record<string, unknown> }[]): {
  groups: Map<string, TalkNotice[]>;
  folded: Set<string>;
} {
  const groups = new Map<string, TalkNotice[]>();
  const folded = new Set<string>();
  let run: { ids: string[]; talks: TalkNotice[] } | null = null;
  const close = () => {
    if (!run || run.talks.length < 2) return;
    for (const id of run.ids.slice(0, -1)) folded.add(id);
    groups.set(run.ids.at(-1) as string, run.talks);
  };
  let mentionBefore: { id: string; talk: TalkNotice } | null = null;
  for (const row of rows) {
    const found = talkNoticeOf(row.meta);
    const talk = found?.mention ? null : found;
    // A closed @mention right before another line between the same two (a hand-off, a later mention): that line
    // stands for both, as an answered talk folds into the newer one.
    if (found && mentionBefore?.talk.askerId === found.askerId && mentionBefore.talk.askedId === found.askedId)
      folded.add(mentionBefore.id);
    mentionBefore = found?.mention && foldsAway(found.item) ? { id: row.id, talk: found } : null;
    const talks = run?.talks;
    const joins =
      talk !== null &&
      talks !== undefined &&
      talks[0]?.handed === talk.handed &&
      !talks.some((x) => x.askerId === talk.askerId && x.askedId === talk.askedId && !foldsAway(x.item)) &&
      (talks.every((x) => x.askedId === talk.askedId) || talks.every((x) => x.askerId === talk.askerId));
    if (talk && run && joins) {
      run.talks.push(talk);
      run.ids.push(row.id);
      continue;
    }
    close();
    run = talk ? { ids: [row.id], talks: [talk] } : null;
  }
  close();
  return { groups, folded };
}

/** Who asked and who was asked across folded talk rows, each agent once, in the order first seen. */
export function talkSides(list: readonly Pick<TalkNotice, "askerId" | "askedId">[]): {
  askers: string[];
  asked: string[];
} {
  return { askers: unique(list.map((x) => x.askerId)), asked: unique(list.map((x) => x.askedId)) };
}

/**
 * The phone's talk card (the line's place in the conversation): "[face] Theo › [face] Atlas", the question in the
 * asker's words, and its state while it says something (no clock). `live`: the agent's colour; `you`: amber, it waits
 * on the reader; `wait`: on someone or something else; `bad`: red.
 */
export type TalkCardTone = "live" | "you" | "wait" | "bad";

export interface TalkCardFoot {
  text: string;
  tone: TalkCardTone;
}

/** Markdown in plain words on one line, for a card's few lines. */
export const plainWords = (markdown: string) => plainLines(markdown).join(" ").trim();

/** The question the card quotes: the one its tap opens, in plain words; null when none was kept. */
export function talkCardQuestion(items: readonly ConsultPairItem[], pair: Pick<ConsultPair, "opens">): string | null {
  const shown = items.find((x) => x.id === pair.opens) ?? items[0];
  return shown?.question ? plainWords(shown.question) || null : null;
}

/** The agents still at work on what they were asked: each in its aura. */
export const talkCardWorking = (items: readonly ConsultPairItem[], pair: Pick<ConsultPair, "tone">) =>
  pair.tone === "live" ? items.filter((c) => c.status === "open").map((c) => c.consultedAgentId) : [];

/**
 * The card's state for each word of a pair's line (`chat.consultPair`, the group's count): the same words as a line
 * of their own, each language's way to start one (ADR 0122). A question out is said of the agent answering it.
 */
const CARD_STATE: Record<string, string> = {
  "chat.consultPair.asking": "chat.talkCard.state.answering",
  "chat.consultPair.working": "chat.talkCard.state.working",
  "chat.consultPair.waitingApproval": "chat.talkCard.state.waitingApproval",
  "chat.consultPair.waitingInput": "chat.talkCard.state.waitingInput",
  "chat.consultPair.waitingComputer": "chat.talkCard.state.waitingComputer",
  "chat.consultPair.waitingProvider": "chat.talkCard.state.waitingProvider",
  "chat.consultPair.waitingPlan": "chat.talkCard.state.waitingPlan",
  "chat.consultPair.waitingBudget": "chat.talkCard.state.waitingBudget",
  "chat.consultPair.waitingYourApproval": "chat.talkCard.state.waitingYourApproval",
  "chat.consultPair.waitingYourAnswer": "chat.talkCard.state.waitingYourAnswer",
  "chat.consultPair.queued": "chat.talkCard.state.queued",
  "chat.consultPair.handedOn": "chat.talkCard.state.handedOn",
  "chat.consultPair.noAnswer": "chat.talkCard.state.noAnswer",
  "chat.consultPair.notFinished": "chat.talkCard.state.notFinished",
  "chat.consultPair.stopped": "chat.talkCard.state.stopped",
  "chat.consultPair.neverStarted": "chat.talkCard.state.neverStarted",
  "chat.consultPair.noReply": "chat.talkCard.state.noReply",
  "chat.consultPair.someAnswered": "chat.talkCard.state.someAnswered",
};

/** A pair's word as the card's state, or null for a word the card has none for. */
function cardState(t: TFunction, key: string | undefined, values?: Record<string, unknown>): string | null {
  const say = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const own = key ? CARD_STATE[key] : undefined;
  return own ? say(own, values) : null;
}

/**
 * The card's footer: the pair's state, "Respondendo", "Esperando sua aprovação", "1 de 2 responderam", "Não
 * terminou", never a clock. None once it all came back: the card is the talk, its tap the conversation.
 */
export function talkCardFoot(t: TFunction, pair: ConsultPair): TalkCardFoot | null {
  if (pair.tone === null) return null;
  const word = cardState(t, pair.word?.key, pair.word?.values);
  return word ? { text: word, tone: pair.tone } : null;
}

/** A handed work's footer, from its line's word (`talkStateOfWork`); none once done. */
export function talkCardWorkFoot(t: TFunction, state: AgentTalkState | null): TalkCardFoot | null {
  const word = state ? cardState(t, state.key, state.values) : null;
  if (!state || !word) return null;
  return { text: word, tone: state.tone === "waiting" ? "you" : state.tone === "failed" ? "bad" : "live" };
}

/** The card's footer for handed work its agent couldn't finish ("Não terminou"). */
export const talkCardFailedFoot = (t: TFunction): TalkCardFoot => ({
  text: t("chat.talkCard.state.notFinished"),
  tone: "bad",
});
