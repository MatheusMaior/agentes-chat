import type { Agent, Channel, DirectMessage, Member, SearchHit, SearchKind } from "@agenteschat/client";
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
import { type AppHref, chatHref } from "../links/logic";

/**
 * Busca (the search bar of Conversas): actions, people, agents and conversations match the words here (the server's
 * search has no kind for who is in the workspace, so the phone finds them in the directory it already holds); the
 * team's outside actions (ADR 0064), messages and files come from the search API (`GET …/search`, kinds `action`,
 * `message` and `file`). Results are grouped (Pessoas, Agentes, Conversas, Ações do time, Mensagens, Arquivos) with a
 * chip per group.
 */

export type SearchAction = "newConversation" | "newTask" | "newAgent";
export const SEARCH_ACTIONS: SearchAction[] = ["newConversation", "newTask", "newAgent"];

/** What the search API is asked for. */
export const SEARCH_KINDS: SearchKind[] = ["action", "message", "file"];

/** The root of every search of a workspace (`packages/client/src/api/keys.ts`): a pull asks them all again. */
export const searchQueryRoot = (orgId: string) => ["org", orgId, "search"] as const;

/** The chips over the results. */
export type SearchFilter = "all" | "chats" | "team" | "messages" | "files";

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

export interface SearchResults {
  actions: SearchAction[];
  /** The workspace's other people, by name or handle: a tap opens our DM (as "New" and the members list do). */
  people: Member[];
  agents: Agent[];
  channels: Channel[];
  dms: DirectMessage[];
  /** What agents already did outside (emails, PRs…), where it happened. */
  team: SearchHit[];
  messages: SearchHit[];
  files: SearchHit[];
}

export type LocalResults = Pick<SearchResults, "actions" | "people" | "agents" | "channels" | "dms">;
export type HitResults = Pick<SearchResults, "team" | "messages" | "files">;

/** What the phone finds by itself, before the server's hits. */
export interface LocalInput {
  actionLabels: Record<SearchAction, string>;
  agents: Agent[];
  channels: Channel[];
  dms: DirectMessage[];
  /** The workspace's people (`GET …/members`); none given, none found. */
  people?: Iterable<Member>;
  /** The signed-in person, never among the people found. */
  meId?: string | null;
  /**
   * Whether an agent's row opens our DM (`startsDm`, as the Agents list's row does); otherwise it opens its page. Its
   * DM row steps aside only when the agent's row opens that same DM. Not given: every agent's does.
   */
  opensDm?: (agent: Agent) => boolean;
}

/** What to show for `q`, given the action labels in the person's language. */
export function searchResults(q: string, input: LocalInput & { hits: SearchHit[] }): SearchResults {
  return { ...localResults(q, localSearchIndex(input)), ...hitResults(q, input.hits) };
}

/** Rows each group the phone finds by itself shows at most. */
const LOCAL_ROWS = 8;

/** People can match anywhere in the directory, even for the last of the eight rows. Fold their names once. */
export function localSearchIndex(input: LocalInput) {
  const people = Array.from(input.people ?? [], (member) => ({
    member,
    name: fold(member.name),
    handle: member.handle ? fold(member.handle) : "",
  }));
  // A popular prefix may visit just eight rows of each other list. A miss visits all of them.
  // Only prepare fields we actually read, shared across matching names, roles and DM handles.
  const fields = new Map<string, string>();
  const lookup = (text: string) => {
    let value = fields.get(text);
    if (value === undefined) {
      value = fold(text);
      fields.set(text, value);
    }
    return value;
  };
  return { ...input, people, lookup };
}

/** The other lists already have their display order, so don't scan past the last visible match. */
function firstMatches<T>(rows: T[], include: (row: T) => boolean): T[] {
  const found: T[] = [];
  for (const row of rows) {
    if (!include(row)) continue;
    found.push(row);
    if (found.length === LOCAL_ROWS) break;
  }
  return found;
}

/**
 * The groups the phone finds by itself: the actions, the people (by name or handle, by name order), the agents (by
 * name, role or handle), the channels and the DMs. A DM whose person or agent already has a row above that opens it
 * is not listed twice.
 */
export function localResults(q: string, input: ReturnType<typeof localSearchIndex>): LocalResults {
  const term = fold(q);
  const includes = (field?: string | null) => !term || (!!field && input.lookup(field).includes(term));
  // Keep only the first page in name order. Equal names stay in directory order.
  const people: Member[] = [];
  for (const { member, name, handle } of input.people) {
    if (member.userId === input.meId || !(name.includes(term) || handle.includes(term))) continue;
    let at = people.length;
    while ((people[at - 1]?.name.localeCompare(member.name) ?? 0) > 0) at--;
    if (at === LOCAL_ROWS) continue;
    people.splice(at, 0, member);
    if (people.length > LOCAL_ROWS) people.pop();
  }
  const agents = firstMatches(input.agents, (a) => includes(a.name) || includes(a.role) || includes(a.handle));
  const opensDm = input.opensDm ?? (() => true);
  const shown = new Set([
    ...people.map((m) => `person:${m.userId}`),
    ...agents.filter(opensDm).map((a) => `agent:${a.id}`),
  ]);
  return {
    actions: SEARCH_ACTIONS.filter((a) => includes(input.actionLabels[a])),
    people,
    agents,
    channels: firstMatches(input.channels, (c) => includes(c.name) || includes(c.topic)),
    dms: firstMatches(
      input.dms,
      (d) => !shown.has(`${d.with.type}:${d.with.id}`) && (includes(d.with.name) || includes(d.with.handle)),
    ),
  };
}

/** The groups the server's hits fill: only hits that open in the app; with no words, nothing. */
export function hitResults(q: string, hits: SearchHit[]): HitResults {
  const words = Boolean(fold(q));
  return {
    team: words ? hits.filter((h) => h.kind === "action" && h.channelIds.length > 0).slice(0, 20) : [],
    messages: words ? hits.filter((h) => h.kind === "message" && h.channelIds.length > 0).slice(0, 20) : [],
    files: words ? hits.filter((h) => h.kind === "file").slice(0, 20) : [],
  };
}

/** Keep the next section within reach. Opening a section shows the same results in the same order. */
export function resultPage<T>(rows: T[], expanded: boolean) {
  const limit = 3;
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

/** How many results each chip has ("Tudo" counts every group but the actions; people go with the conversations). */
export function searchCounts(r: SearchResults): Record<SearchFilter, number> {
  const chats = r.people.length + r.agents.length + r.channels.length + r.dms.length;
  return {
    all: chats + r.team.length + r.messages.length + r.files.length,
    chats,
    team: r.team.length,
    messages: r.messages.length,
    files: r.files.length,
  };
}

/** The results a chip keeps (actions only under "Tudo"). */
export function filterResults(r: SearchResults, filter: SearchFilter): SearchResults {
  const none: SearchResults = {
    actions: [],
    people: [],
    agents: [],
    channels: [],
    dms: [],
    team: [],
    messages: [],
    files: [],
  };
  switch (filter) {
    case "all":
      return r;
    case "chats":
      return { ...none, people: r.people, agents: r.agents, channels: r.channels, dms: r.dms };
    case "team":
      return { ...none, team: r.team };
    case "messages":
      return { ...none, messages: r.messages };
    case "files":
      return { ...none, files: r.files };
  }
}

export const isEmpty = (r: SearchResults) =>
  r.actions.length +
    r.people.length +
    r.agents.length +
    r.channels.length +
    r.dms.length +
    r.team.length +
    r.messages.length +
    r.files.length ===
  0;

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
