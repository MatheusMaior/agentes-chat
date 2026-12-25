import type { Agent, Member, SearchHit, SearchKind } from "@agenteschat/client";
import {
  DM_SEARCH_OPS,
  dedupe,
  inDmOnly,
  markTerms,
  parseSearch,
  SEARCH_OPS,
  type SearchChip,
  type SearchDirectory,
  type SearchOp,
  type SearchPlace,
  type SearchWords,
} from "@agenteschat/client/lib/search-filters";
import type { ConversationRow } from "../chats/logic";
import { type AppHref, chatHref } from "../links/logic";

/**
 * Busca: my conversations, the agents, the people and the actions match the words here (the phone already holds them,
 * and the server's search has no kind for who is in the workspace); messages, files and the team's outside actions
 * (ADR 0064) come from the search API (`GET …/search`, kinds `message`, `file` and `action`). In that order: on a phone
 * the search is above all the way to a conversation.
 */

export type SearchAction = "newConversation" | "newTask" | "newAgent";
export const SEARCH_ACTIONS: SearchAction[] = ["newConversation", "newTask", "newAgent"];

/** What the search API is asked for. */
export const SEARCH_KINDS: SearchKind[] = ["action", "message", "file"];

/** The root of every search of a workspace (`packages/client/src/api/keys.ts`): a pull asks them all again. */
export const searchQueryRoot = (orgId: string) => ["org", orgId, "search"] as const;

/** Lowercase, no accents: "Ação" matches "acao". */
export function fold(s: string) {
  // Most handles and channel names need no Unicode decomposition on the JS thread.
  const letters = /^[ -~]*$/.test(s) ? s : s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  return letters.toLowerCase().trim();
}

export const matches = (q: string, ...fields: (string | null | undefined)[]) => {
  const n = fold(q);
  return !n || fields.some((f) => f && fold(f).includes(n));
};

/** A conversation of mine, as the lists of conversations hold it. */
export type Talk = Extract<ConversationRow, { kind: "channel" | "dm" }>;

/** My conversations among the lists' rows: the channels and the DMs, not the threads. */
export const talksOf = (rows: readonly ConversationRow[]): Talk[] =>
  rows.filter((r): r is Talk => r.kind === "channel" || r.kind === "dm");

/** One the words found, and what they found it `by` when that isn't its name (a topic, an agent's role, a handle). */
export interface FoundTalk {
  row: Talk;
  by: string | null;
}

export interface SearchResults {
  conversations: FoundTalk[];
  /** The agents and the workspace's other people the words name that no conversation above opens already. */
  agents: Agent[];
  people: Member[];
  actions: SearchAction[];
  messages: SearchHit[];
  files: SearchHit[];
  /** What agents already did outside (emails, PRs…), where it happened. */
  team: SearchHit[];
}

export type LocalResults = Pick<SearchResults, "conversations" | "agents" | "people" | "actions">;
export type HitResults = Pick<SearchResults, "messages" | "files" | "team">;

/** Who and what the phone finds by itself, besides its conversations. */
export interface LocalInput {
  actionLabels: Record<SearchAction, string>;
  agents: Agent[];
  /** The workspace's people (`GET …/members`); none given, none found. */
  people?: Iterable<Member>;
  /** The signed-in person, never among the people found. */
  meId?: string | null;
  /**
   * Whether an agent's row opens our DM (`startsDm`, as the Agents list's row does); otherwise it opens its page, and
   * shows beside a conversation with it. Not given: every agent's does.
   */
  opensDm?: (agent: Agent) => boolean;
}

/** Rows each group the phone finds by itself shows at most. */
const LOCAL_ROWS = 8;

/** Between a name's words, besides a space ("nova-loja", "bia.lopes"). */
const BREAKS = " -_./#@:()&+,";
/** One letter alone, of an alphabet that writes a word with several. */
const LETTER = /^[ -\u052f]$/;

/**
 * How well a name answers the words, both folded, best first: it starts with them (0), one of its words does (1), or it
 * has them inside (2), which one letter alone never counts for: almost every name has it. Null: not at all.
 */
export function nameRank(name: string, term: string): 0 | 1 | 2 | null {
  if (name.startsWith(term)) return 0;
  let at = name.indexOf(term);
  if (at < 0) return null;
  for (; at > 0; at = name.indexOf(term, at + 1)) if (BREAKS.includes(name.charAt(at - 1))) return 1;
  return LETTER.test(term) ? null : 2;
}

/** The best `LOCAL_ROWS` by `rank`, those of one rank in the order given, or in `order`'s. */
function bestOf<T>(rows: Iterable<T>, rank: (row: T) => number | null, order?: (a: T, b: T) => number): T[] {
  const ranked: T[][] = [];
  for (const row of rows) {
    const at = rank(row);
    if (at === null) continue;
    ranked[at] ??= [];
    const same = ranked[at];
    let place = same.length;
    while (order && place > 0 && order(same[place - 1] as T, row) > 0) place--;
    if (place === LOCAL_ROWS) continue;
    same.splice(place, 0, row);
    if (same.length > LOCAL_ROWS) same.pop();
  }
  return ranked.flat().slice(0, LOCAL_ROWS);
}

/**
 * The directory as the words are looked for in it, each name folded once however many letters are typed: the people's
 * at once, the rest as they are read.
 */
export function localSearchIndex(input: LocalInput) {
  const people = Array.from(input.people ?? [], (member) => ({
    member,
    name: fold(member.name),
    handle: member.handle ? fold(member.handle) : "",
  }));
  const fields = new Map<string, string>();
  const lookup = (text: string) => {
    let value = fields.get(text);
    if (value === undefined) {
      value = fold(text);
      fields.set(text, value);
    }
    return value;
  };
  return { ...input, people, roles: new Map(input.agents.map((a) => [a.id, a.role])), lookup };
}

/**
 * What the phone finds by itself: my conversations (`talks`, in the lists' order) by their names first, then by a
 * topic, an agent's role or a handle; then the agents and the people no found conversation opens already; then the
 * actions one of whose words the words start.
 */
export function localResults(
  q: string,
  input: ReturnType<typeof localSearchIndex>,
  talks: readonly Talk[],
): LocalResults {
  const term = fold(q);
  // By its name, else by the first of what else it says of itself: after every name, in the same order.
  const match = (name: string, more: readonly (string | null | undefined)[]) => {
    const own = nameRank(input.lookup(name), term);
    if (own !== null) return { rank: own, by: null };
    for (const by of more) {
      const rank = by ? nameRank(input.lookup(by), term) : null;
      if (rank !== null) return { rank: 3 + rank, by: by as string };
    }
    return null;
  };
  const matchOf = (row: Talk) =>
    row.kind === "channel"
      ? match(row.name, [row.topic])
      : match(row.with.name, [input.roles.get(row.with.id), row.with.handle && `@${row.with.handle}`]);
  const conversations = bestOf(talks, (row) => matchOf(row)?.rank ?? null).map((row) => ({
    row,
    by: matchOf(row)?.by ?? null,
  }));
  const opensDm = input.opensDm ?? (() => true);
  const opened = new Set(conversations.map(({ row }) => (row.kind === "dm" ? `${row.with.type}:${row.with.id}` : "")));
  return {
    conversations,
    agents: bestOf(input.agents, (a) =>
      opened.has(`agent:${a.id}`) && opensDm(a) ? null : (match(a.name, [a.role, a.handle])?.rank ?? null),
    ),
    people: bestOf(
      input.people,
      ({ member, name, handle }) => {
        if (member.userId === input.meId || opened.has(`person:${member.userId}`)) return null;
        const rank = nameRank(name, term);
        if (rank !== null) return rank;
        const handled = handle ? nameRank(handle, term) : null;
        return handled === null ? null : 3 + handled;
      },
      (a, b) => a.member.name.localeCompare(b.member.name),
    ).map(({ member }) => member),
    actions: SEARCH_ACTIONS.filter((a) => (nameRank(input.lookup(input.actionLabels[a]), term) ?? 2) < 2),
  };
}

/** The groups the server's hits fill: only hits that open in the app; with no words, nothing. */
export function hitResults(q: string, hits: SearchHit[]): HitResults {
  const words = Boolean(fold(q));
  return {
    messages: words ? hits.filter((h) => h.kind === "message" && h.channelIds.length > 0).slice(0, 20) : [],
    files: words ? hits.filter((h) => h.kind === "file").slice(0, 20) : [],
    team: words ? hits.filter((h) => h.kind === "action" && h.channelIds.length > 0).slice(0, 20) : [],
  };
}

export const isEmpty = (r: SearchResults) => Object.values(r).every((group) => group.length === 0);

/** Keep the next section within reach. Opening a section shows the same results in the same order. */
export function resultPage<T>(rows: T[], expanded: boolean, limit = 3) {
  const folds = rows.length > limit;
  return { shown: folds && !expanded ? rows.slice(0, limit) : rows, folds };
}

/** Aim for the whole phrase. Otherwise an early "de" can hide the "aprovação de compras" that matched. */
export function searchPreview(text: string, terms: readonly string[]) {
  const phrase = terms.join(" ");
  const focus = terms.length > 1 && matches(phrase, text) ? [phrase] : terms;
  const excerpt = excerptAroundMatch(text, focus);
  // A pasted sentence may run past the cut. Its visible words should still light up.
  return { text: excerpt, marks: focus !== terms && !matches(phrase, excerpt) ? terms : focus };
}

/** Put the longest match near the start of the two lines. With filters alone or no literal match, keep the start. */
function excerptAroundMatch(text: string, marks: readonly string[]) {
  const max = 80;
  const context = 18;
  const firstLine = 28;
  // Count code points so neither cut leaves half an emoji.
  const chars = [...text];
  if (chars.length <= firstLine) return text;
  let start = 0;
  if (marks.length) {
    let match = "";
    for (const part of markTerms(text, marks)) {
      if (part.mark && part.text.length > match.length) match = part.text;
    }
    const at = match ? [...text.slice(0, text.indexOf(match))].length : 0;
    if (at > firstLine) {
      // Keep the start of the sentence when it's nearby, otherwise start at a whole word.
      const sentence = chars
        .slice(at - firstLine, at)
        .join("")
        .match(/.*[.!?…] (.*)$/)?.[1];
      start = at - (sentence === undefined ? context : [...sentence].length);
      if (chars[start - 1] !== " ") {
        const space = chars.indexOf(" ", start);
        if (space >= start && space < at) start = space + 1;
      }
    }
  }
  // Mark a cut through a sentence. A complete sentence can start right at the text column.
  const prefix = start && !/[.!?…]/.test(chars[start - 2] ?? "") ? "… " : "";
  const limit = start + max - prefix.length;
  if (chars.length <= limit) return prefix + chars.slice(start).join("");
  const space = chars.lastIndexOf(" ", limit - 1);
  const end = space >= limit - context ? space : limit - 1;
  // Avoid keeping just the first word or two of the following sentence.
  const preview =
    prefix +
    chars
      .slice(start, end)
      .join("")
      .replace(/([.!?…]) [^.!?…]{1,14}$/u, "$1");
  return /[.!?…]$/.test(preview) ? preview : `${preview}…`;
}

/**
 * What the box holds after `value` is typed: a space after a complete operator makes it a chip, unless one of them
 * isn't offered here (`ops`), then it all stays as typed.
 */
export function typeSearch(
  value: string,
  chips: readonly SearchChip[],
  dir: SearchDirectory,
  words: SearchWords,
  ops: readonly SearchOp[] = SEARCH_OPS,
): { chips: SearchChip[]; q: string } {
  if (!/\s$/.test(value)) return { chips: [...chips], q: value };
  const parsed = parseSearch(value, dir, words);
  if (parsed.chips.length === 0 || parsed.chips.some((c) => !ops.includes(c.op)))
    return { chips: [...chips], q: value };
  return { chips: dedupe([...chips, ...parsed.chips]), q: parsed.text ? `${parsed.text} ` : "" };
}

/**
 * The search inside one conversation, as the web's header search: a channel starts in itself (an `in:` chip the
 * person may remove) with every operator; a DM holds to itself (no chip to remove, no who or where).
 * `searched` is what the API is asked, `shown` the chips on the box (and in a recent search).
 */
export function conversationScope(place: SearchPlace, chips: readonly SearchChip[]) {
  const searched = place.dm ? inDmOnly(chips, place) : [...chips];
  return {
    searched,
    shown: place.dm ? searched.slice(1) : searched,
    ops: place.dm ? DM_SEARCH_OPS : SEARCH_OPS,
  };
}

/** Nothing asked beyond the conversation itself: the options and recent searches show, not results. */
export const idleIn = (place: SearchPlace, searched: readonly SearchChip[], text: string) =>
  !text.trim() && searched.every((c) => c.op === "in" && c.place.id === place.id);

type HitPlace = Pick<SearchHit, "channelIds" | "messageId" | "threadId">;
/** A thread's root says its own id as its thread: it stands on the timeline. */
const threadOf = (hit: HitPlace) => (hit.threadId && hit.threadId !== hit.messageId ? hit.threadId : null);

/** Where a message hit opens: its conversation at it, a reply in its thread. */
export const hitHref = (hit: HitPlace): AppHref => chatHref(hit.channelIds[0] ?? "", threadOf(hit), hit.messageId);

/**
 * Where a message hit goes from the conversation `channelId`: one on its own timeline is gone to in place (lit for a
 * moment); a thread's reply opens the thread at it, another conversation's opens there.
 */
export function hitTarget(
  hit: HitPlace,
  channelId: string,
): { kind: "here"; messageId: string } | { kind: "open"; href: AppHref } {
  if (hit.channelIds[0] === channelId && !threadOf(hit) && hit.messageId)
    return { kind: "here", messageId: hit.messageId };
  return { kind: "open", href: hitHref(hit) };
}
