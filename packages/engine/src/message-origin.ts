import { type SQL, schema, sql } from "@agenteschat/db";
import { voiceOf } from "./message-preview";

const { messages } = schema;
type MessageOrigin = schema.MessageOrigin;

/**
 * The one rule for whose words a message carries (ADR 0250): text a person typed in our own apps (`app`), wrote from
 * their own linked outside chat (`surface` with `meta.ownWords`, set only by the bridge's insert for a linked sender's
 * own, non-forwarded message, ADR 0187), or sent through an AI app or token whose connection holds `manage` (`mcp`
 * with `meta.ownWords`, set only by the app tools' insert, `appWordsMeta`), carrying no outside mark, is their own.
 * Everything else (posted through a connection without `manage`, forwarded from another chat, bridged before
 * `ownWords` was recorded, written by the server, written before origins were recorded) is content the agents may
 * read and answer, never the source of a lasting rule, a memory in someone's name, an instruction change, an approval
 * or a permission.
 */
export const ownTyped = (m: {
  authorType: string;
  origin: MessageOrigin | null;
  meta?: Record<string, unknown> | null;
}): boolean =>
  m.authorType === "person" &&
  m.meta?.readOutside !== true &&
  (m.origin === "app" || ((m.origin === "surface" || m.origin === "mcp") && m.meta?.ownWords === true));

/** `ownTyped` as SQL, over `messages` or an alias of it (`m`). */
export const ownTypedSql = (alias?: string): SQL => {
  const [authorType, origin, meta] = alias
    ? [sql.raw(`${alias}.author_type`), sql.raw(`${alias}.origin`), sql.raw(`${alias}.meta`)]
    : [messages.authorType, messages.origin, messages.meta];
  return sql`(${authorType} = 'person' and coalesce(${meta}->>'readOutside', '') <> 'true'
    and (${origin} = 'app' or (${origin} in ('surface', 'mcp') and coalesce(${meta}->>'ownWords', '') = 'true')))`;
};

/** An answer on an agent's choice card (ADR 0124), as `meta.choiceReply` keeps it. */
interface CardReply {
  answers?: { question: string; answer: string }[];
  /** What was written instead of picked, at its question's place. */
  others?: (string | null)[];
  /** Its agent had read outside when it wrote the card. */
  outside?: true;
}
export const cardReplyOf = (meta: Record<string, unknown> | null | undefined) =>
  meta?.choiceReply as CardReply | undefined;

/**
 * What its author said in a message: its body, or on a choice card only the answers. The agent wrote the questions,
 * maybe from an email or a page, so an address or a name in one is not the person's, whatever they answered. Of a card
 * whose words came from outside (`readOutside`), only what they wrote: its options aren't theirs either.
 */
export const ownBody = (m: { body: string; meta?: Record<string, unknown> | null }): string => {
  const reply = cardReplyOf(m.meta);
  if (!reply) return m.body;
  const said = m.meta?.readOutside === true ? reply.others : reply.answers?.map((a) => a.answer);
  return (said ?? []).filter(Boolean).join("\n");
};

/** `ownBody` as SQL, over `messages`. */
export const ownBodySql = () => sql<string>`case when ${messages.meta} ? 'choiceReply' then coalesce((
    select string_agg(said #>> '{}', chr(10)) from jsonb_path_query(${messages.meta}, case
      when ${messages.meta}->>'readOutside' = 'true' then '$.choiceReply.others[*]'::jsonpath
      else '$.choiceReply.answers[*].answer'::jsonpath end) said), '') else ${messages.body} end`;

/** An answer to an agent's question. `picked`: one of the options the agent wrote, not the person's own words. */
export interface Answered {
  question: string;
  answer: string;
  picked?: true;
}

/**
 * The parts of a person's message, told apart by who wrote them. `typed`: what they wrote themselves, by hand or by
 * voice: the message, or what they wrote on a card instead of picking. `quoted`: the lines they quoted, someone else's.
 * `answers`: a card's questions, each with what they picked or wrote. `others`: it can't stand for their words. Relayed;
 * sent by a button in words an app or an agent wrote, or typed elsewhere (`meta.untyped`); a block's proposal; a word to a coding app; a
 * card written after its agent read outside; or someone else's message passed on, which `typed` only comments.
 */
export function wordsOf(m: Parameters<typeof ownTyped>[0] & { body: string }): {
  typed: string;
  quoted: string;
  answers: Answered[];
  others: boolean;
} {
  const meta = m.meta ?? {};
  if (!ownTyped(m) || meta.untyped === true || meta.blockReply || meta.codingReply)
    return { typed: "", quoted: "", answers: [], others: true };
  const reply = cardReplyOf(meta);
  if (reply)
    return {
      typed: (reply.others ?? []).filter(Boolean).join("\n"),
      quoted: "",
      answers: (reply.answers ?? []).map((a, i) => (reply.others?.[i] ? a : { ...a, picked: true })),
      others: reply.outside === true,
    };
  // With no words made out of it, a recording's body holds ours.
  const voice = voiceOf(meta);
  const body = voice?.noWords ? (voice.text ?? "") : m.body;
  // A quoted line ends at `\n` (`quoteLines`), not at the other breaks `.` stops at.
  const quote = /^[ \t]*>[^\n]*/gm;
  return {
    typed: body.replace(quote, ""),
    quoted: (body.match(quote) ?? []).map((line) => line.replace(/^[ \t]*> ?/, "")).join("\n"),
    answers: [],
    others: Boolean(meta.forwarded),
  };
}

/**
 * Whether a person's message asks as them, with none of a relayed one's refusals: their own words, or a card they
 * answered themselves. They read the option before it went as theirs, as on an approval, even where its words came from
 * outside.
 */
export const asksAsPerson = (m: Parameters<typeof ownTyped>[0]): boolean =>
  ownTyped(m) || (Boolean(m.meta?.choiceReply) && (m.origin === "app" || m.meta?.ownWords === true));

/** `asksAsPerson` as SQL, over `messages`. */
export const asksAsPersonSql = () => sql<boolean>`(${ownTypedSql()} or (${messages.meta} ? 'choiceReply'
    and (${messages.origin} = 'app' or coalesce(${messages.meta}->>'ownWords', '') = 'true')))`;

/** Origins that carry text from beyond our apps under a person's name: the prompt marks such a message as relayed. */
const RELAYED: ReadonlySet<MessageOrigin> = new Set(["mcp", "surface"]);

/** A person's message that came through a token, an AI app or a bridge (`RELAYED`) and isn't their own (`ownTyped`). */
export const relayedPersonMessage = (m: {
  authorType: string;
  origin: MessageOrigin | null;
  meta: Record<string, unknown> | null;
}) => m.authorType === "person" && m.origin != null && RELAYED.has(m.origin) && !ownTyped(m);

/**
 * Whose words a bridged message carries (ADR 0250): a forwarded one is someone else's, read as quoted text; anything
 * else came from the linked, confirmed sender itself into its own DM with the right hand (ADR 0187 §7: the bridge acts
 * only for an active link, only there), so it is the person's own words, like a message typed in the app.
 */
export const surfaceWordsMeta = (via: { forwarded?: unknown }) =>
  via.forwarded === true ? { readOutside: true as const } : { ownWords: true as const };

/**
 * Whose words a message sent through an AI app or a personal token carries (ADR 0250 addendum of 2026-12-13): with
 * `manage` the connection may already make every standing change itself (routines, instructions, approvals), so a
 * request it sends an agent is the person's own, as if typed in the app; `write` only sends tasks, so what it posts
 * (a script relaying others' text, a support bot) stays relayed and grants nothing.
 */
export const appWordsMeta = (scopes: readonly string[]) =>
  scopes.includes("manage") ? { ownWords: true as const } : { readOutside: true as const };
