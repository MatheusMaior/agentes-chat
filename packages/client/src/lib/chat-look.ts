import type { Message, ThreadInfo } from "../api/types";
import { isMissedCall } from "./notices";
import { landedAfter } from "./timeline";
import type { Wallpaper } from "./wallpaper";
import type { WikiView } from "./wiki-scene";

/**
 * How a person's conversations look (`chatPrefs` on their membership, on every device). `comfortable` is the original
 * layout (mine in a gray bubble on the right), `left` is one row for everyone, `bubbles` is a chat app's, `compact` puts
 * the time, a small face, the name and the text on one line. Mirrored in packages/engine/src/chat-prefs.ts.
 */
export const CHAT_STYLES = ["comfortable", "left", "bubbles", "compact"] as const;
export type ChatStyle = (typeof CHAT_STYLES)[number];
/** My bubbles: the theme’s ink or a light or strong shade of the conversation’s color. */
export const CHAT_TONES = ["ink", "light", "strong"] as const;
export type ChatTone = (typeof CHAT_TONES)[number];
export const CHAT_OPEN_AT = ["latest", "read"] as const;
export type ChatOpenAt = (typeof CHAT_OPEN_AT)[number];
/**
 * Tamanho do texto, smallest first: the words of every message and the name over them, in every look and conversation.
 * The web's sizes are `--msg-text` and its lines in packages/ui's components.css, the phone's `CHAT_TEXT` in
 * apps/mobile/src/features/chat/look.ts (the system's own text size still applies there).
 */
export const CHAT_TEXT_SIZES = ["xs", "sm", "md", "lg", "xl"] as const;
export type ChatTextSize = (typeof CHAT_TEXT_SIZES)[number];
/**
 * The sidebar's list of people and agents: `detailed` has a big face, the role as a tag, the time and the last message
 * under the name (the phone's home); `compact` is one line, a small face and the role as a tag at the end.
 */
export const CHAT_LIST_STYLES = ["detailed", "compact"] as const;
export type ChatListStyle = (typeof CHAT_LIST_STYLES)[number];
/**
 * Where the sidebar lists agents: `dms` with the people in Mensagens diretas, `sections` in Agentes and a part per
 * sector, as the sidebar did before ADR 0260.
 */
export const CHAT_AGENT_LISTS = ["dms", "sections"] as const;
export type ChatAgentList = (typeof CHAT_AGENT_LISTS)[number];
/**
 * How wide the messages and the composer get on a large screen, in one centered column; `full` has no limit. The sizes
 * are `--chat-column` in apps/web/src/chat/looks.css. The phone has no use for it.
 */
export const CHAT_WIDTHS = ["full", "narrow", "medium", "wide"] as const;
export type ChatWidth = (typeof CHAT_WIDTHS)[number];

/** Only what the person chose: a key not here follows the defaults below, so they can change for everyone else. */
export interface ChatPrefs {
  channelStyle?: ChatStyle;
  dmStyle?: ChatStyle;
  channelTone?: ChatTone;
  dmTone?: ChatTone;
  openAt?: ChatOpenAt;
  textSize?: ChatTextSize;
  /** The sidebar's list of people and agents (`CHAT_LIST_STYLES`). */
  listStyle?: ChatListStyle;
  /** Where the sidebar lists agents (`CHAT_AGENT_LISTS`). */
  agentList?: ChatAgentList;
  /** The conversation's column on the web and the desktop (`CHAT_WIDTHS`). */
  width?: ChatWidth;
  /** Show every message in full, without folding it behind See more. */
  fullMessages?: boolean;
  /** Requests waiting for me sit over the composer, a line in their message (off unless `true`: the cards stay in the messages). */
  dockRequests?: boolean;
  /** "Always send": a report an agent offers about the app goes with its reply, without asking me. */
  feedbackAuto?: boolean;
  /** "Ask me next time": an agent that never asks still brings me, as a card, an approval its own rules send to me. */
  approvalCards?: boolean;
  /** The background behind every conversation (`./wallpaper.ts`); absent: none. */
  wallpaper?: Wallpaper;
  /** A conversation's own background, by channel id, over the two above; absent: as the others. */
  wallpapers?: Record<string, Wallpaper>;
  /** The wiki map's last view (`./wiki-scene.ts`); absent: the brain. */
  wikiView?: WikiView;
}

/** Grouped bubbles on the web and the desktop, unless the person chose a different look. */
export const DEFAULT_CHANNEL_STYLE: ChatStyle = "bubbles";
export const DEFAULT_DM_STYLE: ChatStyle = "bubbles";
/**
 * The phone's own default (ADR 0259, addendum of 2026-12-22): what others say stands on the page itself and mine in
 * one quiet bubble. On a phone's width a bubble around every answer cost a fifth of each line to its sides and its
 * padding, and a long answer read as a block; a page has the room to breathe. A look the person chose still wins.
 */
export const DEFAULT_PHONE_STYLE: ChatStyle = "comfortable";
/**
 * Owner's decision (ADR 0259, addendum of 2026-12-17): my bubbles in a light shade of the conversation's color, the
 * agent's in a DM and the workspace's sky elsewhere. The ink one read as a heavy black block. A saved tone still wins.
 */
export const DEFAULT_CHAT_TONE: ChatTone = "light";
/** Owner's decision: smaller words than before the setting existed, which `lg` comes close to. */
export const DEFAULT_TEXT_SIZE: ChatTextSize = "md";
/**
 * Owner's decision: a conversation opens where the person stopped reading, at a "New" line. Only an explicit `openAt`
 * is stored, so whoever picked "latest" keeps it.
 */
export const DEFAULT_OPEN_AT: ChatOpenAt = "read";

export const textSizeOf = (prefs: ChatPrefs | undefined): ChatTextSize => prefs?.textSize ?? DEFAULT_TEXT_SIZE;
/** Owner's decision: the list reads like the phone's home, the last message under each name. */
export const DEFAULT_LIST_STYLE: ChatListStyle = "detailed";
export const listStyleOf = (prefs: ChatPrefs | undefined): ChatListStyle => prefs?.listStyle ?? DEFAULT_LIST_STYLE;
/** Owner's decision (ADR 0260): agents sit with the people in Mensagens diretas unless the person moves them out. */
export const DEFAULT_AGENT_LIST: ChatAgentList = "dms";
export const agentListOf = (prefs: ChatPrefs | undefined): ChatAgentList => prefs?.agentList ?? DEFAULT_AGENT_LIST;
export const DEFAULT_CHAT_WIDTH: ChatWidth = "full";
export const chatWidthOf = (prefs: ChatPrefs | undefined): ChatWidth => prefs?.width ?? DEFAULT_CHAT_WIDTH;
export const openAtOf = (prefs: ChatPrefs | undefined): ChatOpenAt => prefs?.openAt ?? DEFAULT_OPEN_AT;
/** Owner's decision: requests stay in their messages unless the person puts them over the composer (Aparência). */
export const dockRequestsOf = (prefs: ChatPrefs | undefined): boolean => prefs?.dockRequests === true;

/**
 * A conversation's vertical rhythm, the web's (`--msg-part-gap`, `--msg-turn-gap`, `--msg-card-gap`, `--msg-block`) and
 * the phone's: `part` between what stacks inside one group (a message's parts, the next row of the same turn), `turn`
 * between groups, measured from what shows to what shows. `card` is a card under a message, in its row or in one of its
 * own. In bubbles this is one more part of the turn. `block` is a row's plate past its content, and takes no room. Two blocks fit in a part,
 * so two tinted rows of a turn meet and never overlap.
 */
export const CHAT_RHYTHM: Record<ChatStyle, { part: number; turn: number; card: number; block: number }> = {
  left: { part: 8, turn: 20, card: 8, block: 4 },
  comfortable: { part: 8, turn: 20, card: 8, block: 4 },
  bubbles: { part: 4, turn: 16, card: 4, block: 1 },
  compact: { part: 4, turn: 8, card: 8, block: 1 },
};

/** Only a conversation with one other person or agent uses the DM settings. Groups use the channel settings. */
export function chatLookOf(prefs: ChatPrefs | undefined, dm: boolean): { style: ChatStyle; tone: ChatTone } {
  return dm
    ? { style: prefs?.dmStyle ?? DEFAULT_DM_STYLE, tone: prefs?.dmTone ?? DEFAULT_CHAT_TONE }
    : {
        style: prefs?.channelStyle ?? DEFAULT_CHANNEL_STYLE,
        tone: prefs?.channelTone ?? DEFAULT_CHAT_TONE,
      };
}

/** `chatLookOf` on the phone, whose default is its own (`DEFAULT_PHONE_STYLE`). */
export function phoneLookOf(prefs: ChatPrefs | undefined, dm: boolean): { style: ChatStyle; tone: ChatTone } {
  const chosen = dm ? prefs?.dmStyle : prefs?.channelStyle;
  return { ...chatLookOf(prefs, dm), style: chosen ?? DEFAULT_PHONE_STYLE };
}

/** Whether my own rows stand apart on the right. In the others, a row of mine is a row like anyone's. */
export const mineOnRight = (style: ChatStyle) => style === "comfortable" || style === "bubbles";

/**
 * Whether the other side's rows show their face. A DM whose look keeps mine on the right says who spoke by the side:
 * its header already names the one person or agent there, so no face. Channels, threads and the other looks keep it.
 */
export const facesShown = (style: ChatStyle, dm: boolean) => !(dm && mineOnRight(style));

/** Where a conversation opens the first time it is shown with `unread` messages waiting. */
export const opensAtLastRead = (prefs: ChatPrefs | undefined, unread: number) =>
  openAtOf(prefs) === "read" && unread > 0;

/**
 * The first message that landed after `lastReadAt` and isn't mine: where the "Novas" line goes. An agent's answer to my
 * own AI app (`meta.answersAppOf`, the engine's) isn't unread for me. Null: none in what's loaded.
 */
export function firstUnreadId(
  messages: readonly (Pick<Message, "id" | "author" | "createdAt"> & { meta?: Message["meta"] })[],
  lastReadAt: string | null | undefined,
  meId: string | null,
): string | null {
  const after = lastReadAt ? Date.parse(lastReadAt) : -Infinity;
  const first = messages.find(
    (m) =>
      landedAfter(m, after) &&
      !isMissedCall(m.meta) &&
      !(m.author.type === "person" && m.author.id === meId) &&
      !(meId && m.meta?.answersAppOf === meId),
  );
  return first?.id ?? null;
}

/**
 * A conversation opened with something unread and nothing new at its end: the unread is a reply in a thread, which
 * the conversation shows as one line under the thread's root. The root to bring into view: the thread whose last
 * reply (not mine) is the latest after `lastReadAt`, among the roots in `messages` (the latest page, its own rows,
 * no replies), one with something for me (`unread`) before the others. Null: something new is in the conversation
 * itself, no thread has a reply since, or its root is older than the latest page: a reply in a weeks-old thread would
 * land the person on a message read long ago, so the conversation opens at its end and the thread's line and the
 * Threads mark carry the unread.
 */
export function unreadThreadRootId(
  messages: Parameters<typeof firstUnreadId>[0],
  threads: readonly Pick<ThreadInfo, "id" | "lastMessage" | "unread">[],
  lastReadAt: string | null | undefined,
  meId: string | null,
): string | null {
  if (firstUnreadId(messages, lastReadAt, meId)) return null;
  const after = lastReadAt ? Date.parse(lastReadAt) : -Infinity;
  const drawn = new Set(messages.map((m) => m.id));
  let found: { id: string; at: number; mine: boolean } | null = null;
  for (const x of threads) {
    const last = x.lastMessage;
    if (!last || !drawn.has(x.id) || (last.author.type === "person" && last.author.id === meId)) continue;
    const at = Date.parse(last.createdAt);
    const mine = (x.unread ?? 0) > 0;
    if (at > after && (!found || (mine === found.mine ? at > found.at : mine))) found = { id: x.id, at, mine };
  }
  return found?.id ?? null;
}
