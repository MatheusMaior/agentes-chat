import { type SQL, sql } from "@agenteschat/db";

// Imports no engine module: the lists and events read these, and a walk of the run chain here would load the engine in a
// circle. Who asked is worked out in `app-asker.ts`.

/**
 * `meta.answersAppOf` on an agent's message: the person whose connected AI app asked for it and reads it there. For
 * that person alone it is no news: no `agent_reply` or `thread_reply`, and it never counts as unread (ADR 0071). Anyone
 * else in the conversation hears and counts it as any other. Only `insertMessageWithRuns` writes it. Mirrored in
 * packages/client (`lib/chat-look.ts`).
 */
export const answersAppOf = (meta: Record<string, unknown> | null | undefined): string | null => {
  const userId = meta?.answersAppOf;
  return typeof userId === "string" && userId ? userId : null;
};

/** SQL, on a message's `meta`: it answers the AI app of `userId`, so it is not unread for them. */
export const answersAppSql = (meta: SQL, userId: string): SQL =>
  sql`coalesce(${meta}->>'answersAppOf', '') = ${userId}`;

/** A question, an approval or a secret request: told by that flow, never as a message. */
export const waitsOnPerson = (meta: Record<string, unknown>) =>
  Boolean(meta.questionId || meta.approvalId || meta.secretRequestId);

/** What an agent's message carries when a person has something to do about it: an app can't do it for them. */
const ASKS = [
  "actionCard",
  "calendarProposalId",
  "replyChips",
  "codeSuggestion",
  "missionLink",
  "codingUpdate",
  // A tool switched off on its computer, with the button that turns it on.
  "toolOff",
  // A card that waits for a pick: options (`ask_choices`, not one the agent already went on from) or a vote.
  "asksOnCard",
  // Why it can't answer yet, which its person may clear: no AI connected, a limit, a sign-in, a computer offline.
  "noAi",
  "usageWait",
  "brainUnavailable",
  "noInternet",
];
/** The cards of a screen handed to a person (`browser/handoff.ts`), told by their code alone. */
const HANDOFF_CODES = ["browser_handoff", "desktop_handoff"];

/** Something the person has to do: it is theirs to hear, whoever asked. */
export const asksPerson = (meta: Record<string, unknown>) =>
  waitsOnPerson(meta) || ASKS.some((k) => meta[k]) || HANDOFF_CODES.includes(meta.bodyCode as string);
