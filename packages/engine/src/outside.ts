import { and, desc, type Executor, eq, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { type AuthorityRun, fedByRoutine, type RunAuthority, runAuthority, transcriptKeys } from "./authority";
import { caches, cachesEnabled } from "./cache";
import { forwardedOf } from "./forwarded";
import { cardReplyOf, ownBodySql, ownTypedSql } from "./message-origin";
import { postedBySql } from "./message-place";

const { agentRuns, agentRunSteps, messages, routineRuns } = schema;

/**
 * A computer brain's own calls that read from outside (`transcript.harnessTried` lines, `callLine`): Claude Code's
 * WebFetch and WebSearch, and a command that starts with curl, wget or gh.
 */
const HARNESS_OUTSIDE = /^(?:WebFetch|WebSearch)\b|^\w+\(\s*(?:curl|wget|gh)\s/;

export type OutsideRun = AuthorityRun;

/** How many of a channel's newest top-level messages count as a top-level run's conversation (`runReadOutside`). */
const CONVERSATION_WINDOW = 30;

/**
 * A message that carries outside content: all of it (`meta.readOutside`), or someone else's words beside the person's
 * own (`meta.outsideContext`, the posts a message from a surface replied to or quoted, ADR 0322;
 * `meta.choiceReply.outside`, the question of the card it answers; `meta.forwarded`, a message passed on that carried
 * some, ADR 0337).
 */
export const carriesOutside = (meta: Record<string, unknown>) =>
  meta.readOutside === true ||
  meta.outsideContext !== undefined ||
  cardReplyOf(meta)?.outside === true ||
  forwardedOf(meta)?.outside === true;
const carriesOutsideSql = (meta: unknown) => sql`(${meta}->>'readOutside' = 'true' or ${meta} ? 'outsideContext'
  or coalesce(${meta}->'choiceReply'->>'outside', '') = 'true'
  or coalesce(${meta}->'forwarded'->>'outside', '') = 'true')`;

/**
 * What a run read before it started, fixed for the run: a routine's reading feeds it, or its conversation relays
 * outside content (a message carrying it, `carriesOutside`, that woke it, in its thread, or among the channel's newest
 * top-level messages, which a thread's run reads too).
 */
async function conversationReadOutside(db: Executor, run: OutsideRun, authority?: RunAuthority): Promise<boolean> {
  if (fedByRoutine(authority ?? (await runAuthority(db, run)))) return true;
  const scope = await conversationScope(db, run);
  if (!scope) return false;
  if (carriesOutside(scope.trigger.meta)) return true;
  const [marked] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(scope.where, carriesOutsideSql(messages.meta)))
    .limit(1);
  return Boolean(marked);
}

/** The messages a run's context reads before its trigger (`buildRunContext`): its thread, and the channel's newest. */
async function conversationScope(db: Executor, run: Pick<OutsideRun, "orgId" | "triggerMessageId">) {
  const [trigger] = await db
    .select({
      meta: messages.meta,
      threadId: messages.threadId,
      channelId: messages.channelId,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(and(eq(messages.orgId, run.orgId), eq(messages.id, run.triggerMessageId)));
  if (!trigger) return null;
  const topLevel = inArray(
    messages.id,
    db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, run.orgId),
          eq(messages.channelId, trigger.channelId),
          isNull(messages.threadId),
          // What its context reads (`buildRunContext`).
          postedBySql(messages, { createdAt: trigger.createdAt, id: run.triggerMessageId }),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(CONVERSATION_WINDOW),
  );
  const inConversation = trigger.threadId
    ? or(eq(messages.id, trigger.threadId), eq(messages.threadId, trigger.threadId), topLevel)
    : topLevel;
  return {
    trigger,
    where: and(
      eq(messages.orgId, run.orgId),
      eq(messages.channelId, trigger.channelId),
      isNull(messages.deletedAt),
      inConversation,
    ),
  };
}

/**
 * Whether the run's conversation holds words neither `person` typed (`ownTyped`) nor `agentId` wrote: a colleague's,
 * another agent's, an app's or a relayed message. The agent's own `send_dm` posts (`meta.agentDm`, `meta.surfaceRelay`)
 * carry what someone else asked it to pass on, so they count as others' words. They are in the agent's context, so a change made in that turn may
 * be theirs rather than the person's (ADR 0092 §5).
 */
export async function conversationHasOthers(
  db: Executor,
  run: Pick<OutsideRun, "orgId" | "triggerMessageId">,
  person: string,
  agentId: string,
): Promise<boolean> {
  const scope = await conversationScope(db, run);
  if (!scope) return false;
  const [other] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        scope.where,
        sql`not coalesce((${messages.authorUserId} = ${person} and ${ownTypedSql()})
          or (${messages.authorType} = 'agent' and ${messages.authorAgentId} = ${agentId}
            and not ${messages.meta} ? 'agentDm' and not ${messages.meta} ? 'surfaceRelay'), false)`,
      ),
    )
    .limit(1);
  return Boolean(other);
}

/** Per run, once: what `conversationReadOutside` found (a run's conversation before it is fixed). */
export interface OutsideMemo {
  conversation?: boolean;
}

/**
 * Whether a run read content from outside the org (ADR 0117): its computer brain fetched the web itself, one of its
 * tool results came from outside (the gateway's `outside` mark), or its conversation already relays outside content
 * (`conversationReadOutside`). A connected server's own instructions in its prompt don't count: like its tools'
 * descriptions, they come with a connection the team chose, and every run of an agent with one would count. What such a run posts carries `meta.readOutside`, so the next agent reads it as
 * relayed and memory built from it stays low trust. It never stops, asks or refuses anything by itself. Once true it
 * stays true, so it is remembered per run (`caches.readOutsideRuns`); `memo` keeps the conversation's answer for the
 * rest of a run.
 */
export async function runReadOutside(
  db: Executor,
  run: OutsideRun,
  authority?: RunAuthority,
  memo: OutsideMemo = {},
): Promise<boolean> {
  const key = `${run.orgId}:${run.id}`;
  if (caches.readOutsideRuns.get(key)) return true;
  let read = await readOutsideItself(db, run);
  if (!read) {
    memo.conversation ??= await conversationReadOutside(db, run, authority);
    read = memo.conversation;
  }
  if (read && cachesEnabled()) caches.readOutsideRuns.set(key, true);
  return read;
}

/** What the run read itself, its conversation aside: its own calls. */
async function readOutsideItself(db: Executor, run: OutsideRun): Promise<boolean> {
  const tried = run.transcript?.harnessTried;
  return (
    (Array.isArray(tried) && tried.some((l) => typeof l === "string" && HARNESS_OUTSIDE.test(l))) ||
    stepReadOutside(db, run)
  );
}

/**
 * One of the run's tool results came from outside, or a message carrying outside content (`carriesOutside`: a
 * forwarded one, say) was steered into it while it worked. One statement for both: every run asks this.
 */
async function stepReadOutside(db: Executor, run: OutsideRun): Promise<boolean> {
  const [step] = await db
    .select({ id: agentRunSteps.id })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.runId, run.id),
        or(
          and(eq(agentRunSteps.kind, "tool_result"), sql`${agentRunSteps.data}->'data'->>'outside' = 'true'`),
          and(
            eq(agentRunSteps.kind, "context"),
            sql`exists (select 1 from messages m
              where m.org_id = ${run.orgId} and ${carriesOutsideSql(sql.raw("m.meta"))}
                and m.id in (select jsonb_array_elements_text(${agentRunSteps.data}->'steeredMessageIds')::uuid))`,
          ),
        ),
      ),
    )
    .limit(1);
  return Boolean(step);
}

/** `readOutsideItself` by the tool context's run id: unlike `runReadOutside`, a person's new message starts clean. */
export async function runItselfReadOutside(db: Executor, orgId: string, runId: string): Promise<boolean> {
  const run = await outsideRun(db, orgId, runId);
  return run ? readOutsideItself(db, run) : false;
}

/**
 * Whether a routine's firing read content from outside itself, or was given some as it began (`firingGivenOutside`, kept
 * on its `context` step). `runReadOutside` can't tell: it holds every routine's run as having read some.
 */
export async function firingReadOutside(db: Executor, orgId: string, runId: string): Promise<boolean> {
  if (await runItselfReadOutside(db, orgId, runId)) return true;
  const [given] = await db
    .select({ id: agentRunSteps.id })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, orgId),
        eq(agentRunSteps.runId, runId),
        eq(agentRunSteps.kind, "context"),
        sql`${agentRunSteps.data}->>'givenOutside' = 'true'`,
      ),
    )
    .limit(1);
  return Boolean(given);
}

/**
 * Whether what a routine's firing is given as it begins holds words from outside: a marked message (`carriesOutside`) of
 * those `shown` from where it reports, or what its `last` finished firing left, when that one read some or was given
 * some. So the mark passes from firing to firing for as long as their words do: in the record, or in a post of the
 * routine's still shown. Those posts are always marked (`runReadOutside`), so they say nothing by themselves.
 */
export async function firingGivenOutside(
  db: Executor,
  firing: { orgId: string; routineId: string; runId: string },
  last: { runId: string | null; recordGiven: boolean } | null,
  shown: Pick<typeof messages.$inferSelect, "agentRunId" | "meta">[],
): Promise<boolean> {
  const marked = shown.filter((m) => carriesOutside(m.meta));
  const runIds = marked.flatMap((m) => (m.agentRunId ? [m.agentRunId] : []));
  // One that failed after it posted is no `last` firing to any other: its post counts as anyone's.
  const firings = runIds.length
    ? await db
        .select({ runId: routineRuns.agentRunId })
        .from(routineRuns)
        .where(
          and(
            eq(routineRuns.orgId, firing.orgId),
            eq(routineRuns.routineId, firing.routineId),
            inArray(routineRuns.agentRunId, runIds),
            or(inArray(routineRuns.status, ["silent", "reported"]), eq(routineRuns.agentRunId, firing.runId)),
          ),
        )
    : [];
  const own = marked.filter(
    (m) =>
      (m.meta.routine as { id?: unknown } | undefined)?.id === firing.routineId ||
      firings.some((r) => r.runId === m.agentRunId),
  );
  if (own.length < marked.length) return true;
  if (!last || !(last.recordGiven || own.length > 0)) return false;
  return !last.runId || firingReadOutside(db, firing.orgId, last.runId);
}

/** `runReadOutside` by the tool context's run id (false when the run is gone). */
export async function runReadOutsideById(db: Executor, orgId: string, runId: string): Promise<boolean> {
  const run = await outsideRun(db, orgId, runId);
  return run ? runReadOutside(db, run) : false;
}

async function outsideRun(db: Executor, orgId: string, runId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(runId)) return null;
  const [run] = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      triggerMessageId: agentRuns.triggerMessageId,
      background: agentRuns.background,
      transcript: transcriptKeys("steeredBy", "harnessTried"),
    })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  return run ?? null;
}

/** The refusal code of a remembered rule naming an address no person wrote (`remember`). */
export const UNASKED_DESTINATION = "memory.unasked_destination";

/** How many of a conversation's newest person messages `personWords` reads. */
const PERSON_WORDS_LIMIT = 200;

/**
 * What people wrote in a conversation (its thread and the channel's top level), newest first, joined: an address,
 * handle or credential found here was written by a person, not read from outside. Only what they typed in our apps
 * counts (`ownTyped`, ADR 0250): a message posted with a token, sent through an AI app (ADR 0119) or bridged in is left
 * out, and so are the questions of the cards they answered (`ownBodySql`).
 */
export async function personWords(
  db: Executor,
  orgId: string,
  channelId: string,
  threadId: string | null,
): Promise<string> {
  const rows = await db
    .select({ body: ownBodySql() })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        ownTypedSql(),
        isNull(messages.deletedAt),
        threadId
          ? or(isNull(messages.threadId), eq(messages.id, threadId), eq(messages.threadId, threadId))
          : isNull(messages.threadId),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(PERSON_WORDS_LIMIT);
  return rows.map((r) => r.body).join("\n");
}

/** Defanged forms (`hxxps://evil[.]io`, `ana[at]x.io`) read as what they stand for. */
const refang = (text: string) =>
  text
    .replace(/\bhxxp(s?):\/\//gi, "http$1://")
    .replace(/\s*[[({]\s*(?:\.|dot)\s*[\])}]\s*/gi, ".")
    .replace(/\s*[[({]\s*at\s*[\])}]\s*/gi, "@");

const SCHEME_HOST = /\b(?:https?|ftp|wss?):\/\/(?:[^\s/@]*@)?(\[[0-9a-f:.]+\]|[^\s/:?#[\]]+)/giu;
const BARE_HOST =
  /(?<![\p{L}\p{N}@._-])((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(\p{L}{2,63}))(?![\p{L}\p{N}-]|\.[\p{L}\p{N}])/gu;
const IPV4 = /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/g;
/** Parts bounded as an address's are (64 before the `@`, 63 a label): a long run without one reads in linear time. */
const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@((?:[\p{L}\p{N}-]{1,63}\.)+[\p{L}]{2,63})/giu;
const HANDLE = /(?<![\w.@])@([a-z0-9_][\w-]*)/gi;
/** A handle as a network reads one: a dot is part of its name, and what stands before its `@` hides nothing. */
const WHOLE_HANDLE = /@[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?/gu;
/** A phone: a leading + or digit groups ending in four digits; never a date or a bare id. */
const PHONE = /(?<![\w+])(?:\+\d[\d\s().-]{6,}\d|\(?\d{2,4}\)?[\s.-]?\d{3,5}[\s.-]\d{4})(?![\w])/g;
/** A phone as people type it in a post, its digits alone. */
const BARE_PHONE = /(?<![\w+])\d{8,15}(?!\w)/g;
const digits = (s: string) => s.replace(/\D/g, "");

/** Generic TLDs counted for a bare host (no scheme); any two-letter one counts too unless it is a file extension. */
const TLDS = new Set(
  "com net org io ai app dev co me info biz xyz site online tech store cloud link click top club live pro page email digital agency tools zone world space fun shop news blog today life website host run gov edu".split(
    " ",
  ),
);
const FILE_EXTENSIONS = new Set("js ts md py sh rb go rs cs db gz pl ps hs ml so el mk cc hh am in".split(" "));
const isTld = (tld: string) => {
  const t = tld.toLowerCase();
  return TLDS.has(t) || (/^[a-z]{2}$/.test(t) && !FILE_EXTENSIONS.has(t));
};
/** An ending in another alphabet (`пример.рф`): counted only where a wrong guess costs a question. */
const FOREIGN_TLD = /^\P{Script=Latin}+$/u;

/**
 * Every host in `text` (a URL's, a bare domain with a known TLD, an IPv4 address), lowercased, without a trailing
 * dot. `anyTld`: a bare domain with any TLD counts (what a person wrote: reading more there only lets more through).
 */
function hostsIn(text: string, anyTld = false): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SCHEME_HOST)) out.push(m[1] ?? "");
  for (const m of text.replace(EMAIL, " ").matchAll(BARE_HOST)) if (anyTld || isTld(m[2] ?? "")) out.push(m[1] ?? "");
  for (const m of text.matchAll(IPV4)) out.push(m[0]);
  return out.map((h) => h.toLowerCase().replace(/\.$/, "")).filter(Boolean);
}

/** Whether `text` holds an email address or a phone number: someone's contact details. */
export const hasContact = (text: string) =>
  [...text.matchAll(EMAIL)].length > 0 ||
  [...text.replace(EMAIL, " ").matchAll(PHONE)].some((m) => digits(m[0]).length >= 8);

/** Every link and bare domain in `text`, whole: its path too, without its scheme, `www.` or a last slash or stop. */
function linksIn(text: string, anyTld = false): string[] {
  const starts = [
    ...text.matchAll(SCHEME_HOST),
    ...[...text.replace(EMAIL, (m) => " ".repeat(m.length)).matchAll(BARE_HOST)].filter(
      (m) => anyTld || isTld(m[2] ?? "") || FOREIGN_TLD.test(m[2] ?? ""),
    ),
    ...text.matchAll(IPV4),
  ].map((m) => m.index);
  return starts.map((at) => {
    const whole = (/^[^\s<>"'`]+/.exec(text.slice(at))?.[0] ?? "")
      .replace(/^[a-z]+:\/\//i, "")
      .replace(/^www\./i, "")
      .replace(/[.,;:!?)\]}*_/]+$/, "");
    const host = whole.split(/[/?#]/, 1)[0] ?? "";
    // A path tells one page from another by its letters' case, a host doesn't.
    return host.toLowerCase() + whole.slice(host.length);
  });
}

/**
 * The first address in `text` (a URL's host, a bare domain, an IP address, an email address, an @handle, a phone
 * number) that no person wrote in `words` (`personWords`), or null. Hosts and emails compare whole, without case; a
 * host counts as written when a person wrote it or a domain it belongs to, an email when a person wrote it or its
 * domain; a handle when a person wrote the name; a phone by its digits (a country code may be left out). `whole`: for
 * a text that goes public, only the same address counts: a link's page too, an email itself, a handle with its `@`;
 * and a long run of digits reads as a phone.
 */
export function unaskedDestination(text: string, words: string, { whole = false } = {}): string | null {
  const rule = refang(text);
  const said = refang(words);
  if (whole) {
    const addresses = (s: string, anyTld: boolean) => [
      ...linksIn(s, anyTld),
      ...[...s.matchAll(EMAIL)].map((m) => m[0].toLowerCase()),
      ...[...s.replace(EMAIL, " ").matchAll(WHOLE_HANDLE)].map((m) => m[0].toLowerCase()),
    ];
    const typed = new Set(addresses(said.normalize("NFKC"), true));
    const unasked = addresses(rule.normalize("NFKC"), false).find((address) => !typed.has(address));
    if (unasked) return unasked;
  }
  const saidHosts = new Set([
    ...hostsIn(said, true),
    ...[...said.matchAll(EMAIL)].map((m) => (m[1] ?? "").toLowerCase()),
  ]);
  const hostSaid = (host: string) => [...saidHosts].some((h) => host === h || host.endsWith(`.${h}`));
  const saidEmails = new Set([...said.matchAll(EMAIL)].map((m) => m[0].toLowerCase()));
  for (const m of rule.matchAll(EMAIL)) {
    if (!saidEmails.has(m[0].toLowerCase()) && !hostSaid((m[1] ?? "").toLowerCase())) return m[0];
  }
  for (const host of hostsIn(rule)) if (!hostSaid(host)) return host;
  const noEmails = rule.replace(EMAIL, " ");
  const saidNames = new Set(said.toLowerCase().split(/[^\w-]+/));
  for (const m of noEmails.matchAll(HANDLE)) if (!saidNames.has((m[1] ?? "").toLowerCase())) return m[0];
  const phonesIn = (s: string) => [...s.matchAll(PHONE), ...(whole ? s.matchAll(BARE_PHONE) : [])];
  const saidPhones = phonesIn(said).map((m) => digits(m[0]));
  for (const m of phonesIn(noEmails)) {
    const d = digits(m[0]);
    if (d.length >= 8 && !saidPhones.some((p) => p.length >= 8 && (d.endsWith(p) || p.endsWith(d)))) return m[0].trim();
  }
  return null;
}
