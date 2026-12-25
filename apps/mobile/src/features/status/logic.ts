import type { AgentStatusLine, Availability, MemberPresence, MemberStatus, StatusInput } from "@agenteschat/client";
import { lowerFirst } from "@agenteschat/client/lib/format";
import {
  type AgentFace,
  type AgentLineShown,
  type AgentStatusIcon,
  agentFaceWord,
  clearsText,
  type UntilChoice,
  untilFor,
} from "@agenteschat/client/lib/presence";
import type { TFunction } from "i18next";

/**
 * The phone's Status screen and the lines that show a status (ADR 0084), pure: the draft the screen edits, what
 * it saves, and how a person's or an agent's line reads in a row, a pill and a profile.
 */

/** What you picked, read back from how you appear to yourself (connected or not, "auto" is online). */
export function availabilityOf(presence: MemberPresence | undefined): Availability {
  return presence === "away" || presence === "busy" || presence === "out" || presence === "hidden" ? presence : "auto";
}

/** When the line clears: a choice made now, or the end the saved status already has (null: never). */
export type UntilPick = { choice: UntilChoice } | { at: string | null };

export interface StatusDraft {
  availability: Availability;
  emoji: string | null;
  text: string;
  until: UntilPick;
}

/** The screen starts from your saved availability (the server's, on your own row) and line. */
export function draftOf(
  me: { presence: MemberPresence; status: MemberStatus | null; availability?: Availability } | undefined,
): StatusDraft {
  return {
    availability: me?.availability ?? availabilityOf(me?.presence),
    emoji: me?.status?.emoji ?? null,
    text: me?.status?.text ?? "",
    until: { at: me?.status?.until ?? null },
  };
}

/** The end to save (ISO), or null. */
export const untilOf = (pick: UntilPick, now = new Date()): string | null =>
  "choice" in pick ? untilFor(pick.choice, now) : pick.at;

/** "Salvar": the availability and the line; an empty line clears it. */
export function inputOf(draft: StatusDraft, now = new Date()): StatusInput {
  const text = draft.text.trim();
  return {
    availability: draft.availability,
    status: text ? { text, emoji: draft.emoji, until: untilOf(draft.until, now) } : null,
  };
}

/** Whether the draft holds a suggestion as it was picked (its chip shows chosen). */
export const isSuggestion = (draft: StatusDraft, text: string, emoji: string) =>
  draft.text.trim() === text && draft.emoji === emoji;

/** The emojis offered for a line (the field's key): the suggestions' first, then common ones. */
export const STATUS_EMOJIS: readonly string[] = "💬 📅 🎧 🥪 🤒 🏖️ ☕ 🚗 ✈️ 🏠 💻 🛠️ 📚 🧘 🏃 🎉 👶 💤".split(" ");

/** A person's line in one string: "📅 Em reunião" (the emoji first, when there is one). */
export const lineText = (s: { emoji: string | null; text: string }) => (s.emoji ? `${s.emoji} ${s.text}` : s.text);

/** A person's line with when it clears: "📅 Em reunião · some às 15:00" (nothing said without an end). */
export function personLine(t: TFunction, language: string, s: MemberStatus, now = new Date()): string {
  return s.until ? `${lineText(s)} · ${lowerFirst(clearsText(t, language, s.until, now), language)}` : lineText(s);
}

/**
 * A line with an agent's status in it: the words before it (`lead`, "Trabalhando · "), our icon, then its words (ADR
 * 0084, addendum of 2026-12-13: an agent's line never leads with an emoji). A person's line stays one string.
 */
export interface IconWords {
  lead: string;
  icon: AgentStatusIcon | null;
  text: string;
}
export type StatusWords = string | IconWords;

/** On a phone the badge already says "Working" or "Waiting for you". Leave room for which task. */
export function dmAgentLine(
  t: TFunction,
  presence: AgentFace,
  face: string,
  line: AgentLineShown,
  status: AgentStatusLine | null | undefined,
): StatusWords {
  const work = status?.kind === "work" && !status.text ? status : null;
  // When the titles are private the longer background-work sentence cuts off midway through the count.
  if (work?.count && work.count > 1 && !work.subject && !work.wait)
    return `${face} · ${t("taskManager.tasks", { count: work.count })}`;
  const single =
    work &&
    (work.count ?? 1) === 1 &&
    ((presence === "working" && !work.wait) ||
      (presence === "waiting" && (work.wait === "answer" || work.wait === "approval")));
  const text = single ? work.subject : line.text;
  return text ? { lead: `${face} · `, icon: line.icon, text } : face;
}

/**
 * What a DM's header says under an agent's name (ADR 0084, addendum of 2026-12-22): only what its face can't. Its own
 * line (`set_status`), and why no answer comes now: it waits for you, it is out of office, it has no AI. Never that it
 * is free nor what it is doing: its badge, its aura and the conversation's own working line say those.
 */
export function agentHeaderLine(
  t: TFunction,
  a: { presence: AgentFace; line: AgentLineShown | null; status: { status: AgentStatusLine | null } | undefined },
): StatusWords | undefined {
  const own = a.status?.status ?? null;
  if (a.presence === "waiting" || a.presence === "out" || a.presence === "offline") {
    const face = agentFaceWord(t, a.presence);
    return a.line ? dmAgentLine(t, a.presence, face, a.line, own) : face;
  }
  return a.line && own?.by === "self" ? { lead: "", icon: a.line.icon, text: a.line.text } : undefined;
}

/** The line as words alone: what a screen reader says and what a changed line is told apart by. */
export const wordsOf = (w: StatusWords): string => (typeof w === "string" ? w : `${w.lead}${w.text}`);
