import { and, asc, type Database, eq, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { requireChannelAccess } from "../channels";
import { safeZone, zoneOf } from "../context";
import { ForbiddenError, NotFoundError } from "../errors";
import { publishChannelEvent, publishMessageCreated } from "../events";
import { clockOf, clockSeconds, genderLine } from "../format";
import type { ModelGateway, ServerModel } from "../gateway";
import { createIssue } from "../issues";
import { insertMessage, messageView } from "../messages";
import { can } from "../organizations";
import { BusyJobError, PermanentJobError } from "../outbox";
import { personLocale } from "../requester";
import { callVocabulary } from "./bridge";
import {
  callPerson,
  callRoomTitle,
  callsOnOwnAi,
  MEETING_NAME,
  meetingIdentity,
  outsideMeetingOf,
  voiceConfigUnread,
} from "./calls";
import { meetingPeople } from "./meeting-people";
import { agentCallMeta, writeAnsweredLine } from "./missed-line";
import { recapRecordings } from "./recordings";
import { type CallOwner, type CallRecapCard, UTTERANCE_MARKS, type UtteranceMark } from "./types";
import { type CannotWrite, type VoiceAiDeps, type WrittenAsk, writeOnOwnAi } from "./voice-ai";

const { calls, callMeetings, callParticipants, callUtterances, channels, agents, users, messages } = schema;

/** Fewer words than this and there is nothing to sum up, unless an agent answered someone (`worthARecap`). */
export const RECAP_MIN_WORDS = 40;
/** A question and its answer: below this, an exchange with an agent is a greeting. */
const ANSWERED_MIN_WORDS = 8;
/** People nobody recognised a card names, of a meeting that says hundreds came. */
const OUTSIDERS = 100;
/** About three hours of talk, and what a model with room for 128,000 tokens can still read with its answer. */
const TRANSCRIPT_CHARS = 200_000;
/** Every distinct problem, ask or to-do a call raises: a long working call raises dozens. */
const RECAP_ITEMS = 40;
/**
 * Room for the card's JSON, then twice that once: an hour's call filled 3,000 tokens, and a card cut off there is no
 * card at all.
 */
const RECAP_TOKENS = [8000, 16_000] as const;
/** How long after its call a recap waits for an agent's AI that comes back: a plan's limit of five hours, and some. */
export const RECAP_WAIT_MS = 6 * 3600_000;
/** How often it looks meanwhile: a tenth of the wait so far, within these. */
const RECAP_LOOK_MS = { min: 15_000, max: 10 * 60_000 };
/** How soon the voice service's switch is asked for again, where it was never read. */
const UNREAD_LOOK_MS = 30_000;
/** What an agent's AI comes back from. */
const COMES_BACK: ReadonlySet<string> = new Set(["limit", "getting_ready", "offline", "failing"]);

export interface RecapDeps extends VoiceAiDeps {
  gateway: VoiceAiDeps["gateway"] & Pick<ModelGateway, "complete">;
  /** The workspace's summary model; null: it has none it can call. */
  resolveModel: (orgId: string) => Promise<string | null>;
  /** This server's own model for calls (`VOICE_REPLY_*`), ahead of the workspace's; never where agents are on their own AI. */
  serverModel?: ServerModel;
}

const RECAP_SYSTEM = `You write the recap of a call between people and AI agents, from its transcript.
Each line of the transcript is "[m:ss] <speaker id> <name>: <words>"; a person's id starts with "u", an agent's with "a", that of someone in a meeting held elsewhere whom nothing says is of the workspace with "g". A line that ends in "[cut off]" or "—" was cut off there by someone talking over it: what comes before was heard. "[raised a hand]" and "[lowered the hand]" are someone's raised hand, no words.
The lines come from speech recognition, which mishears names: a word that sounds like one of the names and products listed before the transcript is that one, written as listed.
Answer in the language most of the call was spoken in.
Every action item, decision and section has "at": the time in brackets of the transcript line it comes from, copied as it is there ("4:05"). One that no line says is left out.
- actionItems: every distinct problem, request, idea to build and to-do raised in the call, each its own item even when nobody took it, at most ${RECAP_ITEMS}, each one short and concrete. It says what its line says and no more: never a cause, a failure or a figure nobody spoke of. Something praised, or said to work, is no problem and no item. Two mentions of the same thing are one item. Something said and then taken back ("actually, leave it", "não, esquece"), and something said as a joke, is no item and no decision: read on for how it ended. What someone asked an agent and it answered or did during the call is no item. owner is the speaker id ("u1", "a2") of who said they would do it or agreed when asked, else null: null too for one whose id starts with "g", whose name the item's text then says, and when the call says the people in it won't act on it themselves (feedback or reports for someone else). due is a date (YYYY-MM-DD) only when one was said ("Friday" is the first one after the call's date), else null.
- decisions: what was decided, at most 10, each text one line.
- sections: the call's parts in order, at most 8, each with a short title and two or three sentences; its at is the line where it starts.
Write people's names as the lines have them, and never decide who a line with no name is from.
Never invent anything that wasn't said.`;

const RECAP_SCHEMA = {
  type: "object",
  properties: {
    actionItems: {
      type: "array",
      items: {
        type: "object",
        properties: {
          // First, so the line is found before the item is worded.
          at: { type: "string" },
          text: { type: "string" },
          owner: { type: ["string", "null"] },
          due: { type: ["string", "null"] },
        },
        required: ["at", "text", "owner", "due"],
        additionalProperties: false,
      },
    },
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: { at: { type: "string" }, text: { type: "string" } },
        required: ["at", "text"],
        additionalProperties: false,
      },
    },
    sections: {
      type: "array",
      items: {
        type: "object",
        properties: { at: { type: "string" }, title: { type: "string" }, text: { type: "string" } },
        required: ["at", "title", "text"],
        additionalProperties: false,
      },
    },
  },
  required: ["actionItems", "decisions", "sections"],
  additionalProperties: false,
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** `meta.callRecap` of a message, or null: tolerates anything stored there. */
export function callRecapOf(meta: Record<string, unknown> | null | undefined): CallRecapCard | null {
  const card = meta?.callRecap as Partial<CallRecapCard> | undefined;
  return card && card.v === 1 && typeof card.callId === "string" && Array.isArray(card.actionItems)
    ? (card as CallRecapCard)
    : null;
}

/**
 * Who was in the call, by speaker id, with their names: an agent called again, that didn't come back, spoke all the same.
 * Of an outside meeting, its people of the workspace too.
 */
async function rosterOf(db: Database, call: Pick<typeof calls.$inferSelect, "id" | "orgId">) {
  const callId = call.id;
  const rows = await db
    .select({
      kind: callParticipants.kind,
      userId: callParticipants.userId,
      agentId: callParticipants.agentId,
      joinedAt: callParticipants.joinedAt,
      person: users.name,
      agent: agents.name,
    })
    .from(callParticipants)
    .leftJoin(users, eq(users.id, callParticipants.userId))
    .leftJoin(agents, eq(agents.id, callParticipants.agentId))
    .where(
      and(
        eq(callParticipants.callId, callId),
        sql`(${callParticipants.joinedAt} is not null or exists (select 1 from ${callUtterances} where ${callUtterances.callId} = ${callParticipants.callId} and ${callUtterances.agentId} = ${callParticipants.agentId}))`,
      ),
    )
    .orderBy(asc(callParticipants.joinedAt));
  const seated = rows.map((r) => {
    const kind = r.kind;
    const id = (kind === "person" ? r.userId : r.agentId) ?? "";
    return { kind, id, speaker: `${kind === "person" ? "u" : "a"}:${id}`, name: (r.person ?? r.agent ?? "").trim() };
  });
  const there = (await meetingPeople(db, call)).filter((p) => !seated.some((s) => s.id === p.userId));
  return [
    ...seated,
    ...there.map((p) => ({ kind: "person" as const, id: p.userId, speaker: `u:${p.userId}`, name: p.name.trim() })),
  ];
}

const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * Whether a call has something to sum up: `RECAP_MIN_WORDS` words, or an agent that answered someone out loud (a
 * call of a few quick answers still gets its recap; a greeting doesn't).
 */
function worthARecap(lines: { speaker: string; text: string; startMs: number }[], words: number) {
  if (words >= RECAP_MIN_WORDS) return true;
  const spoken = lines.filter((l) => l.text);
  const firstPerson = Math.min(...spoken.filter((l) => l.speaker.startsWith("u:")).map((l) => l.startMs));
  return words >= ANSWERED_MIN_WORDS && spoken.some((l) => l.speaker.startsWith("a:") && l.startMs > firstPerson);
}

/** A transcript row's words as a model reads them: a line cut short says so, and a hand is a hand, not words. */
export function markedLine(l: { text: string; mark: string | null }) {
  if (l.mark === "hand") return "[raised a hand]";
  if (l.mark === "hand_down") return "[lowered the hand]";
  return l.mark === "cut" ? `${l.text} [cut off]` : l.text;
}

/** Who posts a call's recap (and its recordings' cards): the right hand, else the first agent in the call; null: neither. */
export async function recapAuthor(db: Database, orgId: string, firstAgent: string | null) {
  const [lodi] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.builtin, "right_hand"), isNull(agents.archivedAt)));
  return lodi?.id ?? firstAgent;
}

/** The card's facts that need no model: the call, its length and who was in it, with nothing summed up yet. */
function emptyCard(
  call: typeof calls.$inferSelect,
  title: string,
  roster: Awaited<ReturnType<typeof rosterOf>>,
  words: number,
  state: CallRecapCard["state"],
  recordings: CallRecapCard["recordings"],
  outside: { names: string[] } | null,
): CallRecapCard {
  const endedAt = call.endedAt ?? new Date();
  return {
    v: 1,
    callId: call.id,
    title,
    startedAt: call.startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs: Math.max(0, endedAt.getTime() - call.startedAt.getTime()),
    participants: roster.map((r) => ({ kind: r.kind, id: r.id, name: r.name })),
    actionItems: [],
    decisions: [],
    sections: [],
    words,
    state,
    ...(recordings?.length ? { recordings } : {}),
    ...(outside ? { outside: true } : {}),
    ...(outside?.names.length ? { outsiders: outside.names.map((name) => ({ name })) } : {}),
  };
}

/** A recap's message: one of an outside meeting tells what people from outside said, which no agent takes as orders. */
const recapMeta = (
  card: CallRecapCard,
  bodyParams: { name: string },
  call: Pick<typeof calls.$inferSelect, "id" | "agentRing">,
) => ({
  bodyCode: "call_recap",
  bodyParams,
  callRecap: card,
  ...agentCallMeta(call),
  ...(card.outside ? { readOutside: true } : {}),
});

/** The recap card a call's message holds now, and that message's thread; null: the call has no recap message. */
async function recapMessageOf(db: Database, messageId: string | null) {
  if (!messageId) return null;
  const [row] = await db
    .select({ meta: messages.meta, threadId: messages.threadId })
    .from(messages)
    .where(eq(messages.id, messageId));
  const card = callRecapOf(row?.meta as Record<string, unknown>);
  return card && row ? { card, threadId: row.threadId } : null;
}

/**
 * The moment a call with an agent ends: its recap card in the call's conversation at once, "writing" (who was in it
 * and for how long), which the `call.recap` job fills in, so people see the recap coming and no second message ever
 * appears. A call with nothing to sum up so far (`worthARecap`) gets none here (the job may still post one
 * when the last words take it past). Returns the message's id, or null when none was posted.
 */
export async function openCallRecap(
  deps: Pick<RecapDeps, "db"> & Partial<Pick<RecapDeps, "pubsub">>,
  callId: string,
): Promise<string | null> {
  const { db } = deps;
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (call?.state !== "ended" || call.recapMessageId || !call.hadAgent) return null;
  const lines = await db
    .select({ speaker: callUtterances.speaker, text: callUtterances.text, startMs: callUtterances.startMs })
    .from(callUtterances)
    .where(eq(callUtterances.callId, callId));
  const words = lines.reduce((n, l) => n + wordsIn(l.text), 0);
  if (!worthARecap(lines, words)) return null;
  const [channel] = await db.select().from(channels).where(eq(channels.id, call.channelId));
  if (!channel) return null;
  const roster = await rosterOf(db, call);
  const authorId = await recapAuthor(db, call.orgId, roster.find((r) => r.kind === "agent")?.id ?? null);
  if (!authorId) return null;
  const title = await callRoomTitle(db, channel);
  const card = emptyCard(
    call,
    title,
    roster,
    words,
    "writing",
    await recapRecordings(db, callId),
    (await outsideMeetingOf(db, call)) ? { names: await outsiderNames(db, call) } : null,
  );
  const locale = await personLocale(db, callPerson(call));
  const bodyParams = { name: title };
  const posted = await db.transaction(async (tx) => {
    // The job got there first (it never waits on this): its card stands.
    const [fresh] = await tx.select().from(calls).where(eq(calls.id, callId)).for("update");
    if (!fresh || fresh.recapMessageId) return null;
    const m = await insertMessage(tx, {
      orgId: call.orgId,
      channelId: call.channelId,
      author: { type: "agent", agentId: authorId, runId: null, hop: 1, stretchId: null },
      body: serverText(locale, "chat.body.call_recap", bodyParams),
      meta: recapMeta(card, bodyParams, fresh),
      origin: "system",
    });
    await tx.update(calls).set({ recapMessageId: m.id }).where(eq(calls.id, callId));
    return m;
  });
  if (posted && deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(posted));
  return posted?.id ?? null;
}

/** A card still "writing" when its job gave up: it says so, and the transcript stays a tap away. `ai`: why. */
export const failCallRecap = (
  deps: Pick<RecapDeps, "db"> & Partial<Pick<RecapDeps, "pubsub">>,
  callId: string,
  ai?: CannotWrite,
) => markRecap(deps, callId, { state: "failed", ...(ai ? { ai } : {}) });

/** A card still "writing", with these of its fields (an older `ai` goes); nothing for one that says so already. */
async function markRecap(
  deps: Pick<RecapDeps, "db"> & Partial<Pick<RecapDeps, "pubsub">>,
  callId: string,
  patch: Pick<CallRecapCard, "ai"> & { state?: "failed" },
): Promise<void> {
  const { db } = deps;
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (!call?.recapMessageId) return;
  const [row] = await db
    .update(messages)
    .set({
      meta: sql`jsonb_set(${messages.meta}, '{callRecap}', ((${messages.meta}->'callRecap') - 'ai') || ${JSON.stringify(patch)}::jsonb)`,
    })
    .where(
      and(
        eq(messages.id, call.recapMessageId),
        sql`${messages.meta}->'callRecap'->>'state' = 'writing'`,
        sql`not (${messages.meta}->'callRecap') @> ${JSON.stringify(patch)}::jsonb`,
      ),
    )
    .returning({ meta: messages.meta, threadId: messages.threadId });
  const card = callRecapOf(row?.meta as Record<string, unknown>);
  if (!row || !card) return;
  await publishChannelEvent(deps.pubsub, {
    type: "call_recap.updated",
    channelId: call.channelId,
    threadId: row.threadId,
    messageId: call.recapMessageId,
    recap: card,
  });
}

/** How long since a call ended. */
const ageOf = (deps: Pick<RecapDeps, "now">, call: typeof calls.$inferSelect) =>
  (deps.now?.() ?? new Date()).getTime() - (call.endedAt ?? call.startedAt).getTime();

/**
 * What the AI of an agent of the call wrote, a part of the call each, or null: none of them can, and the card says why.
 * One that comes back is waited for (`RECAP_WAIT_MS`), with the job given back meanwhile, whatever another's AI did.
 */
async function writtenByAgents(
  deps: RecapDeps,
  call: typeof calls.$inferSelect,
  agentIds: string[],
  read: Pick<WrittenAsk, "head" | "text">,
): Promise<Record<string, unknown>[] | null> {
  const written = await writeOnOwnAi(deps, call, agentIds, {
    system: RECAP_SYSTEM,
    ...read,
    schema: RECAP_SCHEMA,
    maxTokens: RECAP_TOKENS,
  });
  if ("parts" in written) return written.parts;
  const now = (deps.now?.() ?? new Date()).getTime();
  const age = ageOf(deps, call);
  const left = RECAP_WAIT_MS - age;
  const waits = written.cannot.filter(
    (c) => COMES_BACK.has(c.code) && left > 0 && (!c.resetsAt || Date.parse(c.resetsAt) - now < left),
  );
  if (waits.length) {
    // A computer on its way takes a moment: the card goes on writing. The rest may take hours.
    const why = waits.some((c) => c.code === "getting_ready" || c.code === "failing") ? undefined : waits[0];
    if (why) await markRecap(deps, call.id, { ai: why });
    const resets = waits.flatMap((c) => (c.resetsAt ? [Date.parse(c.resetsAt) - now] : []));
    const look = Math.min(RECAP_LOOK_MS.max, Math.max(RECAP_LOOK_MS.min, age / 10));
    throw new BusyJobError("no agent's AI can write the recap yet", Math.max(1_000, Math.min(look, ...resets)));
  }
  if (written.error !== undefined) throw written.error;
  const { cannot } = written;
  await failCallRecap(
    deps,
    call.id,
    // Why nobody's could, before why one person's couldn't.
    cannot.find((c) => c.code === "limit") ??
      cannot.find((c) => c.code !== "no_ai" && c.code !== "not_yours") ??
      cannot.find((c) => c.code === "no_ai") ??
      cannot[0],
  );
  return null;
}

/**
 * The `call.recap` job: once a call with an agent ended, its transcript summed up into the card the right hand posted
 * in the call's conversation at its end (`openCallRecap`), or a new one when it posted none. Calls with nothing to
 * sum up (`worthARecap`) get none, and one an agent placed its line (`writeAnsweredLine`). Safe to run twice: a written recap is never written again. Written on the AI of an
 * agent of the call, or where the switch leaves the workspace out (`callsOnOwnAi`) on the server's or the workspace's.
 */
export async function postCallRecap(deps: RecapDeps, callId: string): Promise<string | null> {
  const { db } = deps;
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (call?.state !== "ended" || !call.hadAgent) return null;
  const waiting = await recapMessageOf(db, call.recapMessageId);
  if (call.recapMessageId && waiting?.card.state !== "writing") return null;
  const lines = await db
    .select()
    .from(callUtterances)
    .where(eq(callUtterances.callId, callId))
    .orderBy(asc(callUtterances.startMs));
  const words = lines.reduce((n, l) => n + wordsIn(l.text), 0);
  if (!waiting && !worthARecap(lines, words)) {
    const line = await writeAnsweredLine(db, call);
    if (line) await publishMessageCreated(deps.pubsub, line);
    return null;
  }
  const roster = await rosterOf(db, call);
  // Short ids, never the uuids: on every line those take over a third of the prompt, and one the model copies wrong
  // loses its item's owner.
  const speakers = new Map(roster.map((r, i) => [r.speaker, { ...r, short: `${r.speaker[0]}${i + 1}` }]));
  const meeting = await outsideMeetingOf(db, call);
  const guest = meeting && meetingIdentity(meeting.id);
  const strangers = meeting ? await outsiderNames(db, call) : [];
  const firstAgent = roster.find((r) => r.kind === "agent")?.id ?? null;
  const vocabulary = [
    ...new Set([...roster.map((r) => r.name), ...strangers, ...(await callVocabulary(db, call.orgId))]),
  ]
    .filter(Boolean)
    .slice(0, 300);
  const callDate = new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone(await zoneOf(db, call.orgId, callPerson(call))),
    dateStyle: "full",
  }).format(call.startedAt);
  const head = [
    `Names and products: ${vocabulary.join(", ")}`,
    `The call's date: ${callDate}`,
    ...roster.filter((r) => r.kind === "agent").map((r) => `${r.name}: ${genderLine(r.name)}`),
    "",
    "",
  ].join("\n");
  const said = lines
    .map((l) => {
      const who =
        l.speaker !== guest || l.userId
          ? speakers.get(l.userId ? `u:${l.userId}` : l.speaker)
          : // Not in the roster, so nothing in the recap is ever theirs: nothing says they are of the workspace.
            { short: `g${strangers.indexOf(l.speakerName ?? "") + 1}`, name: l.speakerName ?? MEETING_NAME };
      return `[${clockOf(l.startMs / 1000)}] ${who?.short ?? "?"} ${who?.name ?? ""}: ${markedLine(l)}`;
    })
    .join("\n")
    .slice(0, TRANSCRIPT_CHARS - head.length);
  // Nobody knows yet whose AI writes it, and a card given up on stays so.
  if (ageOf(deps, call) < RECAP_WAIT_MS && (await voiceConfigUnread(deps)))
    throw new BusyJobError("the voice service's switch was never read", UNREAD_LOOK_MS);
  let parts: Record<string, unknown>[] | null = null;
  if (await callsOnOwnAi(deps, call.orgId)) {
    const agentIds = roster.flatMap((r) => (r.kind === "agent" ? [r.id] : []));
    parts = await writtenByAgents(deps, call, agentIds, { head, text: said });
    if (!parts) return null;
  } else {
    const server = deps.serverModel;
    const model = server?.model ?? (await deps.resolveModel(call.orgId));
    if (!model) throw new PermanentJobError("no summary model for this workspace");
    for (const maxTokens of RECAP_TOKENS) {
      const result = await deps.gateway.complete({
        orgId: call.orgId,
        agentId: firstAgent,
        kind: "summary",
        model,
        ...(server ? { server } : {}),
        system: RECAP_SYSTEM,
        messages: [{ role: "user", content: `${head}${said}` }],
        maxTokens,
        outputSchema: RECAP_SCHEMA,
      });
      try {
        parts = [JSON.parse(result.text) as Record<string, unknown>];
        break;
      } catch {}
    }
    // Never an empty card: the job tries again later.
    if (!parts) throw new Error("the recap's answer was not a whole card");
  }
  const ownerOf = (v: unknown): CallOwner | null => {
    const who = [...speakers.values()].find((r) => r.short === v);
    return who ? { kind: who.kind, id: who.id } : null;
  };
  const starts = new Map(lines.map((l) => [Math.floor(l.startMs / 1000), l.startMs]));
  /** When the line an entry names was said; undefined: no line was said then, so nothing in the call backs it. */
  const saidAt = (entry: Record<string, unknown>) => starts.get(clockSeconds(str(entry?.at, 20)) ?? -1);
  const written = parts;
  /** Every part's entries, in order. Past `max` the part with the most gives up its last, so no part is lost whole. */
  const list = (key: string, max: number, keep: (entry: Record<string, unknown>) => boolean = () => true) => {
    const each = written.map((p) => (Array.isArray(p[key]) ? (p[key] as Record<string, unknown>[]).filter(keep) : []));
    for (let n = each.flat().length; n > Math.max(max, each.length); n--)
      each.reduce((most, one) => (one.length > most.length ? one : most)).pop();
    return each.flat();
  };
  const backed = (entry: Record<string, unknown>) => saidAt(entry) !== undefined;
  const [channel] = await db.select().from(channels).where(eq(channels.id, call.channelId));
  if (!channel) return null;
  const title = await callRoomTitle(db, channel);
  const card: CallRecapCard = {
    ...emptyCard(
      call,
      title,
      roster,
      words,
      "posted",
      await recapRecordings(db, callId),
      meeting && { names: strangers },
    ),
    actionItems: list("actionItems", RECAP_ITEMS, backed).flatMap((i, n) => {
      const text = str(i.text, 1000);
      const due = str(i.due, 10);
      return text
        ? [
            {
              id: `a${n + 1}`,
              text,
              owner: ownerOf(i.owner),
              due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
              taskNumber: null,
            },
          ]
        : [];
    }),
    decisions: list("decisions", 10, (d) => backed(d) && str(d.text, 1000) !== "").map((d) => str(d.text, 1000)),
    sections: list("sections", 8).flatMap((s) => {
      const sTitle = str(s.title, 200);
      return sTitle ? [{ title: sTitle, text: str(s.text, 4000), atMs: saidAt(s) ?? null }] : [];
    }),
  };
  if (waiting && call.recapMessageId) {
    const messageId = call.recapMessageId;
    // Decided once: of two workers on the same job, the second finds the card written.
    const [filled] = await db
      .update(messages)
      .set({ meta: sql`jsonb_set(${messages.meta}, '{callRecap}', ${JSON.stringify(card)}::jsonb)` })
      .where(and(eq(messages.id, messageId), sql`${messages.meta}->'callRecap'->>'state' = 'writing'`))
      .returning({ id: messages.id });
    if (!filled) return null;
    await publishChannelEvent(deps.pubsub, {
      type: "call_recap.updated",
      channelId: call.channelId,
      threadId: waiting.threadId,
      messageId,
      recap: card,
    });
    return messageId;
  }
  const authorId = await recapAuthor(db, call.orgId, firstAgent);
  if (!authorId) return null;
  const locale = await personLocale(db, callPerson(call));
  const bodyParams = { name: title };
  const posted = await db.transaction(async (tx) => {
    // Two workers on the same job: the second finds the recap there.
    const [fresh] = await tx.select().from(calls).where(eq(calls.id, callId)).for("update");
    if (!fresh || fresh.recapMessageId) return null;
    const m = await insertMessage(tx, {
      orgId: call.orgId,
      channelId: call.channelId,
      author: { type: "agent", agentId: authorId, runId: null, hop: 1, stretchId: null },
      body: serverText(locale, "chat.body.call_recap", bodyParams),
      meta: recapMeta(card, bodyParams, fresh),
      origin: "system",
    });
    await tx.update(calls).set({ recapMessageId: m.id }).where(eq(calls.id, callId));
    return m;
  });
  if (posted && deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(posted));
  return posted?.id ?? null;
}

/**
 * "Make tasks" on a recap card: one task per action item, its owner assigned, in the call's conversation (so who sees
 * the tasks is who reads it). Decided once: a second press, on any device, gets the card as the first one made it.
 */
export async function makeRecapTasks(
  deps: Pick<RecapDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  callId: string,
): Promise<CallRecapCard> {
  const { db } = deps;
  const [call] = await db
    .select()
    .from(calls)
    .where(and(eq(calls.orgId, orgId), eq(calls.id, callId)));
  if (!call?.recapMessageId) throw new NotFoundError("This call has no recap", "call.no_recap");
  const { membership } = await requireChannelAccess(db, userId, orgId, call.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const messageId = call.recapMessageId;
  const claimed = await db
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{callRecap,state}', '"tasks_made"')` })
    .where(
      and(
        eq(messages.id, messageId),
        eq(messages.channelId, call.channelId),
        sql`${messages.meta}->'callRecap'->>'state' = 'posted'`,
      ),
    )
    .returning({ meta: messages.meta, threadId: messages.threadId });
  if (claimed.length === 0) {
    const [row] = await db.select({ meta: messages.meta }).from(messages).where(eq(messages.id, messageId));
    const card = callRecapOf(row?.meta as Record<string, unknown>);
    if (!card) throw new NotFoundError("This call has no recap", "call.no_recap");
    return card;
  }
  const card = callRecapOf(claimed[0]?.meta as Record<string, unknown>) as CallRecapCard;
  const actor = { type: "person" as const, userId };
  const source = { type: "message" as const, channelId: call.channelId, messageId };
  for (const item of card.actionItems) {
    const input = {
      title: item.text.slice(0, 300),
      dueDate: item.due,
      source,
      channelId: call.channelId,
    };
    const owner = item.owner ? [{ type: item.owner.kind, id: item.owner.id }] : [];
    // An owner who may no longer take tasks here leaves the task unassigned rather than unmade.
    const issue = await createIssue(deps, actor, orgId, { ...input, assignees: owner }).catch(() =>
      createIssue(deps, actor, orgId, input),
    );
    item.taskNumber = issue.number;
  }
  card.state = "tasks_made";
  await db
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{callRecap}', ${JSON.stringify(card)}::jsonb)` })
    .where(eq(messages.id, messageId));
  await publishChannelEvent(deps.pubsub, {
    type: "call_recap.updated",
    channelId: call.channelId,
    threadId: claimed[0]?.threadId ?? null,
    messageId,
    recap: card,
  });
  return card;
}

/** The people a meeting showed that nothing proved to be the workspace's, by name alone. */
async function outsiderNames(db: Database, call: Pick<typeof calls.$inferSelect, "id" | "orgId">) {
  const [row] = await db
    .select({ people: callMeetings.people })
    .from(callMeetings)
    .where(and(eq(callMeetings.orgId, call.orgId), eq(callMeetings.callId, call.id)));
  const names = (row?.people?.items ?? []).flatMap((p) => (!p.userId && p.name ? [p.name] : []));
  return [...new Set(names)].slice(0, OUTSIDERS);
}

/** What was said in a call, for someone who reads its conversation (people only: agents use `read_call_transcript`). */
export async function callTranscript(db: Database, orgId: string, callId: string) {
  const lines = await db
    .select({ l: callUtterances, member: users.name })
    .from(callUtterances)
    // The meeting's name for a member is what they typed there, another member's maybe: theirs here is their own.
    .leftJoin(users, and(eq(users.id, callUtterances.userId), isNotNull(callUtterances.speakerName)))
    .where(and(eq(callUtterances.orgId, orgId), eq(callUtterances.callId, callId)))
    .orderBy(asc(callUtterances.startMs));
  return lines.map(({ l, member }) => ({
    speaker: l.speaker,
    kind: l.speaker.startsWith("a:") ? ("agent" as const) : ("person" as const),
    id: l.speaker.slice(2),
    ...(l.speakerName ? { name: member || l.speakerName, ...(l.userId ? {} : { outside: true as const }) } : {}),
    startMs: l.startMs,
    endMs: l.endMs,
    text: l.text,
    lang: l.lang,
    mark: (UTTERANCE_MARKS as readonly string[]).includes(l.mark ?? "") ? (l.mark as UtteranceMark) : null,
  }));
}

/** The conversation a call happened in, or null for no such call in the workspace. */
export async function callChannel(db: Database, orgId: string, callId: string) {
  const [row] = await db
    .select({ channelId: calls.channelId })
    .from(calls)
    .where(and(eq(calls.orgId, orgId), eq(calls.id, callId)));
  return row?.channelId ?? null;
}
