import type { TFunction } from "i18next";
import { ApiError } from "../api/http";
import type { ChoiceQuestion, Message } from "../api/types";
import { errorText, noAnswer } from "./errors";
import { tooLongRefusal } from "./message-length";

/**
 * Choice cards (ADR 0124), the same on the web and the phone: options numbered 1, 2, 3… as an agent's question's
 * answers are, then "Another answer" (a written answer, picked as the index past the last option), one question at a
 * time with Back and Next, and the answer sent once every question has its pick. Pure.
 */

/** An option's mark on the card: its number (0 → "1"), the key that picks it. */
export const choiceLetter = (i: number) => String(i + 1);

/** The option a number key picks ("2" → 1), or null when the key names none of `count` options (1 to 9 only). */
export function choiceOfKey(key: string, count: number): number | null {
  if (!/^[1-9]$/.test(key)) return null;
  const i = Number(key) - 1;
  return i < count ? i : null;
}

export interface ChoiceDraft {
  step: number;
  picks: (number | null)[];
  /** What was written for a question answered in words, at its place. */
  others: (string | null)[];
}

/** What a card sends: the pick of each question, and what was written where one was answered in words. */
export interface ChoiceAnswer {
  picks: number[];
  others?: (string | null)[];
}

export const emptyDraft = (questions: readonly ChoiceQuestion[]): ChoiceDraft => ({
  step: 0,
  picks: questions.map(() => null),
  others: questions.map(() => null),
});

/**
 * An option's quiet line under its words: the agent's mark on its recommended one first ("Recommended", or "Going with
 * this" on a card it went on with), then its description.
 */
export function choiceDetail(option: ChoiceQuestion["options"][number], mark: string): string | undefined {
  if (!option.recommended) return option.description;
  return option.description ? `${mark} · ${option.description}` : mark;
}

/** The pick that is "Outra resposta" on a question: the one past its last option. */
export const otherChoice = (q: ChoiceQuestion) => q.options.length;

/**
 * A pick on the current question (`written`: what was written for "Outra resposta"). It goes to the next question
 * still open, and `send` holds every pick once none is left: a one-question card answers on the first click.
 */
export function pickChoice(
  draft: ChoiceDraft,
  option: number,
  written?: string,
): { draft: ChoiceDraft; send: ChoiceAnswer | null } {
  const picks = draft.picks.map((p, i) => (i === draft.step ? option : p));
  const others = draft.picks.map((_, i) => (i === draft.step ? (written ?? null) : (draft.others[i] ?? null)));
  const open = picks.findIndex((p, i) => p === null && i > draft.step);
  const anyOpen = picks.indexOf(null);
  if (anyOpen === -1) {
    const send = { picks: picks as number[], ...(others.some((o) => o !== null) ? { others } : {}) };
    return { draft: { ...draft, picks, others }, send };
  }
  return { draft: { step: open === -1 ? anyOpen : open, picks, others }, send: null };
}

/** Back and Next: Next only past a question already answered. */
export function moveStep(draft: ChoiceDraft, by: -1 | 1): ChoiceDraft {
  const step = draft.step + by;
  if (step < 0 || step >= draft.picks.length) return draft;
  if (by === 1 && draft.picks[draft.step] === null) return draft;
  return { ...draft, step };
}

/** What was picked, or written instead, question by question, as the answered card shows it. */
export function choiceSummary(
  questions: readonly ChoiceQuestion[],
  picks: readonly number[],
  others: readonly (string | null)[] = [],
) {
  return questions.map((q, i) => {
    const pick = picks[i] ?? -1;
    const written = pick === otherChoice(q) ? others[i] : null;
    return {
      question: q.question,
      letter: pick >= 0 ? choiceLetter(pick) : "",
      label: written ?? q.options[pick]?.label ?? "",
      ...(written ? { written: true } : {}),
    };
  });
}

/** The person's reply as its compact line shows it: without the agent's @handle the server put in front. */
export const choiceReplyLine = (body: string) => body.replace(/^@[\w.-]+\s+/, "");

export interface ChoiceReplyRow {
  question: string;
  answer: string;
}

/**
 * The reply's questions and answers apart (`meta.choiceReply.answers`), so the question reads quiet and the answer
 * stands out; null when the message doesn't carry them or its words no longer say them (then it is one line).
 */
export function choiceReplyRows(
  body: string,
  meta: Record<string, unknown> | null | undefined,
): ChoiceReplyRow[] | null {
  const reply = meta?.choiceReply as { answers?: unknown } | undefined;
  const answers = reply?.answers;
  if (!Array.isArray(answers) || answers.length === 0) return null;
  const rows = answers.filter(
    (a): a is ChoiceReplyRow =>
      typeof a === "object" && a !== null && typeof a.question === "string" && typeof a.answer === "string",
  );
  if (rows.length !== answers.length) return null;
  const said = rows.map((r) => `${r.question} ${r.answer}`).join("\n");
  return said === choiceReplyLine(body) ? rows : null;
}

/**
 * When the very next row already says every question and answer, the person's own message is the
 * record. Omit just that card from the agent's row. Keep the original message and all its files intact
 * for links and actions. If either row goes away, the card still makes sense by itself.
 */
export function choiceAnsweredBelow(card: Message, reply: Message): string | undefined {
  const id = (reply.meta?.choiceReply as { id?: unknown } | undefined)?.id;
  if (
    typeof id !== "string" ||
    !id ||
    reply.local ||
    card.local ||
    card.author.type !== "agent" ||
    reply.author.type !== "person" ||
    card.channelId !== reply.channelId ||
    card.threadId !== reply.threadId ||
    !card.body.trim() ||
    !choiceReplyRows(reply.body, reply.meta)
  )
    return;
  const files = card.meta?.artifacts;
  if (Array.isArray(files) && files.some((f) => f?.id === id && !f.deleted)) return id;
}

/** Someone answered first (409 `choices.answered`): not a failure to retry, the card just shows their pick. */
export const answeredFirst = (e: unknown) => e instanceof ApiError && e.code === "choices.answered";

/**
 * Why a pick wasn't taken: a written answer too long (`fix` says what to do), the server's refusal, or no answer from
 * it. A failure of the server's own says nothing the person can use: `failed`.
 */
export const choiceFailure = (t: TFunction, locale: string, e: unknown, words: { failed: string; fix: string }) =>
  tooLongRefusal(t, locale, e, words.fix) ??
  (noAnswer(e) || (e instanceof ApiError && e.status < 500) ? errorText(t, e, locale) : words.failed);
