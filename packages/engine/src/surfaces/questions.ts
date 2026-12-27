import { type PubSub, type RateLimiter, retryInSeconds } from "@agenteschat/adapters";
import { and, type Database, eq, gt, inArray, isNull, or, schema } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { formatList } from "@agenteschat/i18n/format";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { eventMeeting } from "@agenteschat/ui/meeting-link";
import { type ArtifactDeps, getArtifact } from "../artifacts";
import { answerChoices, getChoices, getPoll, votePoll } from "../blocks";
import { type CalendarDeps, confirmCalendarProposal, dismissCalendarProposal, formatSlot } from "../calendar";
import { MEETING_PLATFORM } from "../calls/meetings";
import { zoneOf } from "../context";
import { ConflictError, ForbiddenError, NotFoundError, TooManyError, ValidationError } from "../errors";
import { hasQuestionMark } from "../format";
import { inMillisecondOf } from "../message-place";
import { requireChangePermission } from "../organizations";
import { answerQuestion } from "../questions";
import { surfaceOn } from "./config";
import { SURFACE_DELIVERY_KEEP_MS } from "./deliveries";
import { type SurfaceLinkRow, senderLinks } from "./links";

/**
 * A question the outside chat surface (ADR 0187) shows with options to tap: an `ask_user` question with choices, a
 * choice card of one question (`ask_choices`), a vote (`start_poll`) or an event to confirm (`propose_event`). Its id
 * is the message that asks it, so a tap is taken only from a sender that message was delivered to. The tap is the
 * person's own answer, recorded as the app records it; words typed instead reach the agent as any message does.
 */
export interface SurfaceQuestion {
  id: string;
  title: string;
  options: { id: string; title: string }[];
}

/** The most options a question goes out with: a chat's list holds about this many. */
export const SURFACE_QUESTION_OPTIONS = 10;
/** Taps a person may send a minute, as many as the messages they may post (`postFromSurface`). */
const ANSWERS_PER_MINUTE = { limit: 20, windowMs: 60_000 };

const { agentQuestions, agents, artifacts, calendarProposals, channels, messages, surfaceDeliveries, users } = schema;

type Asked = { kind: "question" | "choices" | "poll" | "event"; id: string };

/** What the message asks, by its meta: its question, its first choice card or vote, or its event proposal. */
async function askedBy(db: Database, orgId: string, meta: Record<string, unknown>): Promise<Asked | null> {
  if (typeof meta.questionId === "string") return { kind: "question", id: meta.questionId };
  const refs = Array.isArray(meta.artifacts)
    ? (meta.artifacts as { id?: unknown; deleted?: unknown }[]).flatMap((r) =>
        typeof r?.id === "string" && r.deleted !== true ? [r.id] : [],
      )
    : [];
  if (refs.length > 0) {
    const cards = await db
      .select({ id: artifacts.id, kind: artifacts.kind })
      .from(artifacts)
      .where(
        and(
          eq(artifacts.orgId, orgId),
          inArray(artifacts.id, refs),
          inArray(artifacts.kind, ["choices", "poll"]),
          isNull(artifacts.deletedAt),
        ),
      );
    const first = refs.map((id) => cards.find((c) => c.id === id)).find((c) => c !== undefined);
    if (first) return { kind: first.kind === "poll" ? "poll" : "choices", id: first.id };
  }
  if (typeof meta.calendarProposalId === "string") return { kind: "event", id: meta.calendarProposalId };
  return null;
}

/** A question's words, after whose email it is about (`postPauseCards`): the service shows no card that says so. */
export const withEmailLine = (meta: Record<string, unknown>, text: string) =>
  typeof meta.emailLine === "string" ? `${meta.emailLine}\n\n${text}` : text;

const indexed = (titles: string[]) => titles.map((title, i) => ({ id: String(i), title }));

/** The card behind `asked` as the artifact `userId` reads, or null when they can't (or no storage is set). */
const cardOf = (deps: { artifacts?: ArtifactDeps }, userId: string, orgId: string, id: string) =>
  deps.artifacts
    ? getArtifact(deps.artifacts, { type: "person", userId }, orgId, id).catch(() => null)
    : Promise.resolve(null);

/**
 * The question `m` asks `userId`, while it is still theirs to answer: open, not answered by them, for them (or for
 * anyone), and with 2 to `SURFACE_QUESTION_OPTIONS` options. Null otherwise: the message goes as words and its card.
 * A choice card of several questions is not one: a tap answers one question.
 */
export async function surfaceQuestionOf(
  deps: { db: Database; artifacts?: ArtifactDeps },
  orgId: string,
  m: { id: string; meta: Record<string, unknown> },
  userId: string,
  locale: AppLocale,
): Promise<SurfaceQuestion | null> {
  const { db } = deps;
  const asked = await askedBy(db, orgId, m.meta);
  if (!asked) return null;
  const question = await (async () => {
    if (asked.kind === "question") {
      const [q] = await db
        .select()
        .from(agentQuestions)
        .where(and(eq(agentQuestions.orgId, orgId), eq(agentQuestions.id, asked.id)));
      const open = q?.status === "open" && q.expiresAt > new Date() && q.kind !== "location";
      if (!q || !open || (q.requestedForUserId && q.requestedForUserId !== userId)) return null;
      return { title: withEmailLine(m.meta, q.text), options: indexed(q.choices ?? []) };
    }
    if (asked.kind === "event") {
      const [p] = await db
        .select()
        .from(calendarProposals)
        .where(and(eq(calendarProposals.orgId, orgId), eq(calendarProposals.id, asked.id)));
      if (p?.status !== "pending" || p.requesterUserId !== userId) return null;
      // The chat shows all the app's card does, the end and who is invited. The button says it invites only when the
      // proposal names someone besides who asked, who makes the event and is never invited to it (`createCalendarEvent`).
      const meeting = eventMeeting(p.location);
      const [room] = p.callChannelId
        ? await db
            .select({ name: channels.name })
            .from(channels)
            .where(and(eq(channels.id, p.callChannelId), eq(channels.kind, "channel")))
        : [];
      const place = meeting ? MEETING_PLATFORM[meeting.platform] : p.location;
      const slot = formatSlot(p.startAt, p.endAt, await zoneOf(db, orgId, userId), locale);
      const when = [slot, room && `#${room.name}`, place].filter(Boolean).join(" · ");
      const invited = p.participants;
      const ids = (type: string) => invited.filter((a) => a.type === type).map((a) => a.id);
      const [people, bots] = await Promise.all([
        ids("person").length
          ? db
              .select({ id: users.id, name: users.name })
              .from(users)
              .where(inArray(users.id, ids("person")))
          : [],
        ids("agent").length
          ? db
              .select({ id: agents.id, name: agents.name })
              .from(agents)
              .where(and(eq(agents.orgId, orgId), inArray(agents.id, ids("agent"))))
          : [],
      ]);
      const names = invited.flatMap((a) => [...people, ...bots].find((r) => r.id === a.id)?.name ?? []);
      const invitesOthers = invited.some((a) => !(a.type === "person" && a.id === userId));
      const detail = names.length
        ? serverText(locale, "calendar.proposalDetail", { when, people: formatList(locale, names) })
        : when;
      return {
        title: `${serverText(locale, "chat.body.calendar_proposal", { title: p.title })}\n${detail}`,
        options: [
          { id: "confirm", title: serverText(locale, invitesOthers ? "calendar.confirm" : "calendar.confirmAlone") },
          { id: "dismiss", title: serverText(locale, "calendar.otherTime") },
        ],
      };
    }
    const card = await cardOf(deps, userId, orgId, asked.id);
    const artifactDeps = deps.artifacts;
    if (!card || !artifactDeps) return null;
    if (card.content.kind === "choices") {
      const [only, ...more] = card.content.questions;
      if (!only || more.length > 0) return null;
      if ((await getChoices(artifactDeps, userId, orgId, asked.id)).answer) return null;
      // A button holds a label alone: the agent's mark goes under the question, as the app's card shows it.
      const marked = only.options.find((o) => o.recommended);
      const mark = marked
        ? `\n${serverText(locale, card.content.goOn ? "choices.goingWith" : "choices.recommended")}: ${marked.label}`
        : "";
      return { title: `${only.question}${mark}`, options: indexed(only.options.map((o) => o.label)) };
    }
    // A vote of several options takes them in one call, which one tap can't make: it goes as words and its card.
    if (card.content.kind === "poll" && !card.content.multiple) {
      const poll = await getPoll(artifactDeps, userId, orgId, asked.id);
      const voted = poll.votes.some((v) => v.userId === userId);
      if (poll.closedAt || new Date(poll.closesAt) <= new Date() || voted) return null;
      return { title: card.content.question, options: indexed(card.content.options) };
    }
    return null;
  })();
  const fits = question && question.options.length >= 2 && question.options.length <= SURFACE_QUESTION_OPTIONS;
  return fits ? { id: m.id, ...question } : null;
}

/**
 * The question read once on the surface. A reply that is one line asking already (`ask_choices` puts one short line
 * around its card) is the question, in those words: the card's wording of it would ask the same again. A longer reply
 * keeps its words above the card's question, which a side question at its end must not replace. A title that holds
 * the reply's words (an `ask_user` question, an event's line) is left as it is, for the service to tell apart.
 */
export function askedOnce(text: string, question: SurfaceQuestion | null) {
  const said = text.trim();
  const asks = said !== "" && !said.includes("\n") && hasQuestionMark(said);
  // ponytail: a one-line question about something else than the card replaces the card's wording; a judge call if
  // that shows up.
  if (!question || !asks || question.title.includes(said)) return { text, question };
  return { text: "", question: { ...question, title: said } };
}

export type SurfaceAnswerOutcome = "answered" | "already_answered" | "closed";

/**
 * One answer for an id that names no question, one never delivered to this sender or reported unsent, and one that
 * is not theirs to answer: the surface learns none of it.
 */
const gone = () => new NotFoundError("No question for this sender to answer", "surface.question_gone");

/** An option's index among `count`, or a refusal: the service only sends back ids it was given. */
function pick(option: string, count: number): number {
  const i = /^\d{1,2}$/.test(option) ? Number(option) : -1;
  if (i < 0 || i >= count) throw new ValidationError("No such option", "surface.no_option");
  return i;
}

/**
 * A linked sender's tap on an option of a question a delivery showed them (`surfaceQuestionOf`): answered as the
 * account the delivery went to, by the app's own call for it, with the app's checks. `already_answered` and `closed`
 * change nothing: a second tap, an answer that came another way first, a question that ran out or a vote that closed.
 */
export async function answerSurfaceQuestion(
  deps: {
    db: Database;
    pubsub: PubSub;
    rateLimiter: RateLimiter;
    artifacts?: ArtifactDeps;
    /** As the app's calendar routes have it: the invitations' links. */
    publicUrl?: string;
    calls?: CalendarDeps["calls"];
  } & Omit<Parameters<typeof answerChoices>[0], keyof ArtifactDeps | "pubsub">,
  input: { externalId: string; questionId: string; option: string },
): Promise<{ outcome: SurfaceAnswerOutcome; orgId: string; link: SurfaceLinkRow }> {
  const { db } = deps;
  const surface = surfaceOn();
  if (!surface) throw new NotFoundError("This sender is not linked", "surface.unlinked");
  const links = await senderLinks(db, input.externalId);
  if (links.length === 0) throw new NotFoundError("This sender is not linked", "surface.unlinked");
  const [row] = await db
    .select({
      linkId: surfaceDeliveries.linkId,
      orgId: surfaceDeliveries.orgId,
      at: surfaceDeliveries.messageCreatedAt,
    })
    .from(surfaceDeliveries)
    .where(
      and(
        eq(surfaceDeliveries.kind, "reply"),
        eq(surfaceDeliveries.messageId, input.questionId),
        gt(surfaceDeliveries.createdAt, new Date(Date.now() - SURFACE_DELIVERY_KEEP_MS)),
        inArray(
          surfaceDeliveries.linkId,
          links.map((l) => l.id),
        ),
        or(isNull(surfaceDeliveries.outcome), eq(surfaceDeliveries.outcome, "sent")),
      ),
    )
    .limit(1);
  const link = links.find((l) => l.id === row?.linkId);
  if (!row?.at || !link) throw gone();
  const { orgId } = row;
  const userId = link.userId;
  const [message] = await db
    .select({ meta: messages.meta, deletedAt: messages.deletedAt })
    .from(messages)
    .where(
      and(eq(messages.orgId, orgId), eq(messages.id, input.questionId), inMillisecondOf(messages.createdAt, row.at)),
    );
  if (!message || message.deletedAt) throw gone();
  const asked = await askedBy(db, orgId, message.meta);
  if (!asked) throw gone();
  const done = (outcome: SurfaceAnswerOutcome) => ({ outcome, orgId, link });
  try {
    // The app's routes refuse every change in a workspace being deleted before any of these calls runs.
    await requireChangePermission(db, userId, orgId, "read");
    const taken = await deps.rateLimiter.consume(`surface:answer:${userId}`, ANSWERS_PER_MINUTE);
    if (!taken.allowed) {
      throw new TooManyError("Too many answers from this person", "surface.rate_limited", {
        retryIn: retryInSeconds(taken.resetAt),
        window: "minute",
      });
    }
    if (asked.kind === "question") {
      const [q] = await db
        .select()
        .from(agentQuestions)
        .where(and(eq(agentQuestions.orgId, orgId), eq(agentQuestions.id, asked.id)));
      if (!q) throw gone();
      const choice = (q.choices ?? [])[pick(input.option, q.choices?.length ?? 0)];
      try {
        await answerQuestion(deps, userId, orgId, q.id, { choice });
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
        // Read again: an answer given another way at the same moment is one, not a question that ran out.
        const [now] = await db
          .select({ status: agentQuestions.status })
          .from(agentQuestions)
          .where(eq(agentQuestions.id, q.id));
        return done(now?.status === "answered" || now?.status === "dismissed" ? "already_answered" : "closed");
      }
      return done("answered");
    }
    if (asked.kind === "event") {
      const decision = input.option === "confirm" || input.option === "dismiss" ? input.option : null;
      if (!decision) throw new ValidationError("No such option", "surface.no_option");
      const proposalOf = async () => {
        const [p] = await db
          .select()
          .from(calendarProposals)
          .where(and(eq(calendarProposals.orgId, orgId), eq(calendarProposals.id, asked.id)));
        return p;
      };
      // Only the one who asked decides from the chat, as only they are offered it (`surfaceQuestionOf`): the app also
      // lets an admin decide, which a delivery of someone else's proposal to an admin's link would otherwise allow.
      if ((await proposalOf())?.requesterUserId !== userId) throw gone();
      try {
        if (decision === "confirm") await confirmCalendarProposal(deps, userId, orgId, asked.id);
        else await dismissCalendarProposal(deps, userId, orgId, asked.id);
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        const p = await proposalOf();
        if (!p || p.status === "pending") throw error;
        return done("already_answered");
      }
      return done("answered");
    }
    const card = await cardOf(deps, userId, orgId, asked.id);
    if (!card || !deps.artifacts) throw gone();
    const artifactDeps = { ...deps.artifacts, pubsub: deps.pubsub };
    if (card.content.kind === "choices") {
      const [only, ...more] = card.content.questions;
      if (!only || more.length > 0) throw gone();
      try {
        await answerChoices({ ...deps, ...artifactDeps }, userId, orgId, asked.id, {
          picks: [pick(input.option, only.options.length)],
          // A surface message, so the run it starts answers on the surface (`surfaceOfRun`).
          meta: { via: { kind: "surface", surface: surface.id, linkId: link.id } },
        });
      } catch (error) {
        if (error instanceof ConflictError && error.code === "choices.answered") return done("already_answered");
        throw error;
      }
      return done("answered");
    }
    if (card.content.kind !== "poll" || card.content.multiple) throw gone();
    // `votePoll` replaces a vote: a tap from an older list, after the person voted, would change it.
    const poll = await getPoll(artifactDeps, userId, orgId, asked.id);
    if (!poll.closedAt && poll.votes.some((v) => v.userId === userId)) return done("already_answered");
    try {
      await votePoll(artifactDeps, userId, orgId, asked.id, [pick(input.option, card.content.options.length)]);
    } catch (error) {
      if (error instanceof ValidationError && error.code === "poll.closed") return done("closed");
      throw error;
    }
    return done("answered");
  } catch (error) {
    // Not this account's to answer, or no longer readable to it: the same answer as an id that names nothing.
    if (error instanceof ForbiddenError || (error instanceof NotFoundError && error.code !== "surface.question_gone"))
      throw gone();
    throw error;
  }
}
