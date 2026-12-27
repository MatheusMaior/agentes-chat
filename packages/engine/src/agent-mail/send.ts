import {
  AGENT_MAIL_FILES_MAX_BYTES,
  type AgentMail,
  AgentMailError,
  type AgentMailSent,
  MailAuthError,
  type MailFile,
} from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, gt, lt, schema, sql } from "@agenteschat/db";
import { type ArtifactDeps, type SentFile, sentFileOf } from "../artifacts";
import { recordAudit } from "../audit";
import { plainLines } from "../email/inert";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { shownName, withBytes } from "../mail/files";
import { addressDomain, oneLine } from "../mail/text";
import { recordOperatorEvent } from "../operator-events";
import { enqueue } from "../outbox";
import { standingRefusal } from "../standing";
import { agentMailFor, provisionAgain } from "./addresses";
import { CUT_REFUSAL, isCut } from "./cut";
import { failSends, sendingWaits } from "./domains";
import { type AgentMailItem, distinctAddresses, mailSettings, TO_OUTSIDER, teammatesAt } from "./ingest";
import { MAY_SAY_INSIDE } from "./inside";
import {
  emailHealth,
  LEFT_OUT,
  lockAgentMail,
  OUTGOING,
  recipientsSql,
  sendLimitReached,
  tellOfPause,
  unansweredJob,
} from "./limits";

const { agentMailItems, agentMailThreads, agentRunSteps, agents, approvals } = schema;

/** How long the provider remembers a request's key: a repeat within it never sends twice, one after it could. */
const KEY_LIFE_MS = 24 * 3600_000;

/** Says once an hour that the provider refuses what an operator has to look at: `{ code }`. It fails, so it is logged. */
export const AGENT_MAIL_REFUSED_JOB = "agent_mail.refused";
/** Refusals of the account or of our own request, not of one email: until someone acts, every workspace's fail. */
const OPERATORS_TO_FIX = new Set([
  "restricted_api_key",
  "plan_limit_reached",
  "held_by_provider",
  "invalid_idempotent_request",
]);

/** An email of an agent's own, its recipients in full and its words with the signature. */
export interface OwnEmail {
  addressId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  /** The email it answers, whose conversation it goes on. */
  answers: AgentMailItem | null;
}

/** With what its row keeps of the files it carries. */
type Carried = OwnEmail & { files: AgentMailItem["attachments"] };

/** The bytes of an email's files, when it is given to the provider. */
type ReadFiles = (item: AgentMailItem) => Promise<MailFile[]>;

export type SendResult =
  | { state: "sent" }
  /** Not taken yet: it goes out by itself. */
  | { state: "later" }
  /** `sentId`: the email of this run that had already left in its place (`sentAlready`, `sentBeforeCut`). */
  | { state: "refused"; message: string; sentId?: string };

/** What a send stopped by the server's own rules is told, by `agent_mail_items.reason`. */
export const STOPPED = {
  address_gone:
    "The address this conversation was at has been removed, so nothing can be sent in it. Write a new email with mail_own_send instead.",
  off: "This email address is turned off, so nothing can be sent from it.",
  archived: "This agent is archived, so it sends no email.",
  workspace_paused: "Work here is paused, so no email goes out.",
  sending_paused: "Sending email is paused here.",
} as const;

/** Everyone it goes to. */
export const everyone = (mail: Pick<OwnEmail, "to" | "cc" | "bcc">) =>
  distinctAddresses([...mail.to, ...mail.cc, ...mail.bcc]);

/**
 * `text` as a person sees it (`plainLines`), ending with who wrote it, once: the server's own words, whatever the agent
 * wrote there.
 */
export function signed(text: string, agent: string, workspace: string): string {
  const signature = [oneLine(agent), `AI agent at ${oneLine(workspace)}`];
  const lines = plainLines(text).split("\n");
  const drop = new Set([...signature, "", "--"].map((l) => l.toLowerCase()));
  while (lines.length > 0 && drop.has((lines.at(-1) ?? "").trim().toLowerCase())) lines.pop();
  return [...lines, "", ...signature].join("\n").trimStart();
}

/** Why nothing leaves this address now; null: it may. The admins hear of a pause met here (`tellOfPause`). */
export async function sendStopped(
  db: Executor,
  addressId: string | null,
  now: Date,
): Promise<{ code: keyof typeof STOPPED; message: string } | null> {
  const settings = addressId ? await mailSettings(db, { id: addressId }) : null;
  const stopped = (code: keyof typeof STOPPED, more = "") => ({ code, message: `${STOPPED[code]}${more}` });
  if (!settings) return stopped("address_gone");
  if (!settings.address.enabled || !agentMailFor(settings.address.orgId)) return stopped("off");
  const { orgId, agentId } = settings.address;
  if (settings.agent.archivedAt) return stopped("archived");
  if (await standingRefusal(db, orgId, agentId)) return stopped("workspace_paused");
  const health = await emailHealth(db, orgId, now);
  if (health.status !== "paused") return null;
  await tellOfPause(db, orgId, health, now);
  return stopped("sending_paused", ` ${pausedWhy(health)}`);
}

export const pausedWhy = ({ metric, resumesAt }: Awaited<ReturnType<typeof emailHealth>>) =>
  `Too many recent emails ${metric === "bounce" ? "came back" : "were reported as spam"}. It opens again at ${resumesAt?.toISOString().slice(0, 16).replace("T", " ")} UTC.`;

/**
 * Sends one email of a run's tool call (`key`: the call's own; `approvalId`: a person said yes to it). The same call
 * again only tells what became of the email it began, so it never leaves twice. The caller checked who may receive it;
 * this checks what may have changed since, and the limits, one send of the workspace at a time. `attach`: the files it
 * carries, or why it can't go with them.
 */
export async function sendOwnEmail(
  db: Database,
  call: { orgId: string; agentId: string; runId: string; key: string; approvalId?: string },
  email: OwnEmail,
  attach: () => SentFile[] | Promise<SentFile[] | string> = () => [],
  now = new Date(),
): Promise<SendResult> {
  const { orgId, agentId, runId, key, approvalId } = call;
  // A file may have changed since the call began the email, which takes nothing back.
  const [begun] = await db.select().from(agentMailItems).where(eq(agentMailItems.sendKey, key));
  if (begun) return outcome(begun) ?? LATER;
  const attached = await attach();
  if (typeof attached === "string") return refused(attached);
  // Read before the email begins: one that can't be read stops it here.
  const bytes = await withBytes(attached);
  const files = attached.map(({ id, pin, name, size, contentType }) => ({ id, pin, name, size, contentType }));
  const mail: Carried = { ...email, files };
  const claimed = await db.transaction(async (tx) => {
    await lockAgentMail(tx, call);
    const [begun] = await tx.select().from(agentMailItems).where(eq(agentMailItems.sendKey, key));
    if (begun) return outcome(begun) ?? LATER;
    // Under a new id when the model makes the call again: its result never reached it.
    const same = approvalId ? null : await sentAlready(tx, runId, mail);
    if (same)
      return { ...refused("You already sent this same email, and it won't go out twice. Go on."), sentId: same.id };
    const before = approvalId ? null : await sentBeforeCut(tx, runId, mail);
    if (before)
      return {
        ...refused(
          `You already sent this before your work was interrupted. Don't send it again: write only what is new, if anything.\n\n${before.text}`,
        ),
        sentId: before.id,
      };
    if (await isCut(tx, runId)) return refused(CUT_REFUSAL);
    if (mail.answers) {
      const [answered] = await tx
        .select({ state: agentMailItems.state })
        .from(agentMailItems)
        .where(eq(agentMailItems.id, mail.answers.id));
      if (answered?.state === "held") return refused("This email is in Spam now, so it is not answered.");
    }
    const stopped = await sendStopped(tx, mail.addressId, now);
    if (stopped) return refused(stopped.message);
    const recipients = everyone(mail);
    const limit = await sendLimitReached(tx, { orgId, agentId }, recipients, now);
    if (limit) return refused(limit);
    if (mail.answers) {
      const [other] = await tx
        .select({ id: agentMailItems.id })
        .from(agentMailItems)
        .where(and(eq(agentMailItems.answersId, mail.answers.id), eq(agentMailItems.state, "sending")));
      if (other) return refused("Another answer to this email is on its way out. Wait for it before you write again.");
    }
    const { members, inside, lapsed } = await teammatesAt(tx, orgId, recipients);
    const internal = (a: string) => inside.has(a) || lapsed.has(a);
    const ours = recipients.every((a) => members.has(a) || internal(a));
    const [from] = await tx.select({ name: agents.name }).from(agents).where(eq(agents.id, agentId));
    const [item] = await tx
      .insert(agentMailItems)
      .values({
        orgId,
        agentId,
        addressId: mail.addressId,
        threadId: mail.answers?.threadId,
        answersId: mail.answers?.id,
        memberId: mail.answers?.memberId ?? (ours ? recipients.flatMap((a) => members.get(a) ?? [])[0] : null),
        internal: mail.answers?.internal || recipients.every(internal),
        flags: distinctAddresses([...mail.to, ...mail.cc])
          .filter((a) => !members.has(a) && !internal(a))
          .map((a) => `${TO_OUTSIDER}${a}`),
        direction: "out",
        fromName: from?.name,
        toAddresses: mail.to,
        ccAddresses: mail.cc,
        bccAddresses: mail.bcc,
        subject: mail.subject,
        text: mail.text,
        attachments: mail.files,
        state: "sending",
        runId,
        approvalId,
        sendKey: key,
        at: now,
        checkedAt: now,
      })
      .returning();
    if (!item) throw new Error("item insert returned nothing");
    return item;
  });
  if (!("id" in claimed)) return claimed;
  try {
    return await deliver(db, claimed, async () => bytes, now);
  } catch (error) {
    // The sweep goes on with it, and reports what stays wrong.
    if (error instanceof AgentMailError || error instanceof MailAuthError) return LATER;
    throw error;
  }
}

/**
 * One attempt at an email that is `sending`, by the call that made it or by the sweep, which claims it first
 * (`finishSends`). Throws what the provider may take later: the email then stays as it is, and the next attempt repeats
 * the same request under the same key.
 */
export async function deliver(
  db: Database,
  item: AgentMailItem,
  read: ReadFiles = readAgain(undefined),
  now = new Date(),
): Promise<SendResult> {
  const settings = item.addressId ? await mailSettings(db, { id: item.addressId }) : null;
  const stopped = await sendStopped(db, item.addressId, now);
  if (!settings || stopped) return fail(db, item, stopped?.code ?? "address_gone", stopped?.message);
  if (now.getTime() - item.at.getTime() > KEY_LIFE_MS) return fail(db, item, "expired");
  const mail = agentMailFor(item.orgId);
  const { inboxId } = settings.address;
  // Its inbox is being made again, or the workspace's domain is broken.
  if (!mail || !inboxId || (await sendingWaits(db, settings.address))) return LATER;
  try {
    const sent = await hand(db, mail, inboxId, item, read);
    if (typeof sent === "string") return await fail(db, item, sent);
    await saveSent(db, item, sent);
    return { state: "sent" };
  } catch (error) {
    if (!(error instanceof AgentMailError)) throw error;
    if (error.code === "inbox_missing")
      await db.transaction((tx) => provisionAgain(tx, settings.address.id, "creating", undefined, inboxId));
    if (error.retryable) throw error;
    // The one refusal the agent can put right.
    const why = item.attachments.length > 0 && error.code === "validation_error" ? FILE_REFUSED : undefined;
    return fail(db, item, error.code, why);
  }
}

const FILE_REFUSED =
  "The email did not go out: the mail service refused it, most likely for one of its files. Programs, scripts and archives that hold them can't be sent by email.";

/** The files of an email that waited, read again as they were when it was written. */
export const readAgain =
  (artifacts: ArtifactDeps | undefined): ReadFiles =>
  async ({ orgId, attachments }) => {
    if (attachments.length === 0) return [];
    if (!artifacts) throw new Error("no file storage to read an email's files from");
    const files: SentFile[] = [];
    for (const { id, pin, name } of attachments) {
      const file = await sentFileOf(artifacts, null, orgId, id, AGENT_MAIL_FILES_MAX_BYTES, pin);
      // A new title changes no version, and is the file's name and a document's heading.
      if (shownName(file.name) !== name)
        throw new ConflictError("this file was renamed since", "artifact.changed_since");
      files.push({ ...file, name });
    }
    return withBytes(files);
  };

/** Gives one email to the provider; a string: why it doesn't take it. */
async function hand(
  db: Database,
  mail: AgentMail,
  inboxId: string,
  item: AgentMailItem,
  read: ReadFiles,
): Promise<AgentMailSent | string> {
  const answered = await answeredBy(db, item);
  if (item.answersId && !answered) return "not_found";
  const text = item.text ?? "";
  const mine = eq(agentMailItems.id, item.id);
  let { draftId } = item;
  /** Keeps the draft it goes out as, the first one made: a slow attempt may still be at work beside this one. */
  const keepDraft = async (id: string) => {
    const [kept] = await db
      .update(agentMailItems)
      .set({ draftId: sql`coalesce(${agentMailItems.draftId}, ${id})` })
      .where(mine)
      .returning({ draftId: agentMailItems.draftId });
    const first = kept?.draftId ?? id;
    // One left behind unsent does nothing.
    if (first !== id) await mail.deleteDraft(inboxId, id).catch(() => {});
    return first;
  };
  // The provider's own reply knows no other recipient and follows a Reply-To: only an answer to who wrote is one. A
  // person's yes to anything stands past its rules, so what they approved goes as a draft.
  const plain =
    answered &&
    !item.approvalId &&
    item.attachments.length === 0 &&
    item.ccAddresses.length + item.bccAddresses.length === 0 &&
    item.toAddresses.length === 1 &&
    item.toAddresses[0] === answered.from &&
    answered.replyTo.every((a) => a === answered.from);
  if (!draftId && plain) {
    const { threadId, emailId } = answered;
    const result = await mail.reply({ inboxId, threadId, emailId, text, key: `${item.id}:reply` });
    if (result.state === "sent") return result;
    if (!result.releasable) {
      await mail.deleteDraft(inboxId, result.draftId);
      return result.reasons[0] ?? "held_by_provider";
    }
    draftId = await keepDraft(result.draftId);
  }
  if (!draftId) {
    const { toAddresses: to, ccAddresses: cc, bccAddresses: bcc, subject } = item;
    const answers = answered ? { answers: { threadId: answered.threadId, emailId: answered.emailId } } : {};
    let attachments: MailFile[];
    try {
      attachments = await read(item);
    } catch (error) {
      // Changed or deleted since: it goes out as it was approved or not at all.
      const gone = [ConflictError, NotFoundError, ValidationError].some((kind) => error instanceof kind);
      if (gone) return "file_changed";
      throw error;
    }
    const made = await mail.createDraft({
      inboxId,
      to,
      cc,
      bcc,
      subject: subject ?? "",
      text,
      attachments,
      ...answers,
    });
    draftId = await keepDraft(made.draftId);
  }
  try {
    return await mail.sendDraft({ inboxId, draftId, key: `${item.id}:draft` });
  } catch (error) {
    // Its words may be another's by now, or it went with its inbox: the next attempt writes it again.
    if (error instanceof AgentMailError && (error.code === "draft_changed" || error.code === "inbox_missing"))
      await db
        .update(agentMailItems)
        .set({ draftId: null })
        .where(and(mine, eq(agentMailItems.draftId, draftId)));
    throw error;
  }
}

/** The email `item` answers, by the provider's ids. */
async function answeredBy(db: Executor, item: AgentMailItem) {
  if (!item.answersId) return null;
  const [row] = await db
    .select({
      emailId: agentMailItems.providerEmailId,
      from: agentMailItems.fromAddress,
      replyTo: agentMailItems.replyTo,
      threadId: agentMailThreads.providerThreadId,
    })
    .from(agentMailItems)
    .innerJoin(agentMailThreads, eq(agentMailThreads.id, agentMailItems.threadId))
    .where(eq(agentMailItems.id, item.answersId));
  return row?.emailId ? { ...row, emailId: row.emailId } : null;
}

/**
 * What went out: its ids, its conversation with who is in it now, and its lines in the audit log. A blind copy joins
 * nobody: the others don't know of them, so their answer starts a conversation of its own.
 */
async function saveSent(db: Database, item: AgentMailItem, sent: AgentMailSent) {
  const recipients = everyone({ to: item.toAddresses, cc: item.ccAddresses, bcc: item.bccAddresses });
  const open = distinctAddresses([...item.toAddresses, ...item.ccAddresses]);
  const { orgId, agentId, addressId } = item;
  await db.transaction(async (tx) => {
    await lockAgentMail(tx, item);
    const [mine] = await tx
      .update(agentMailItems)
      .set({ state: "sent", providerEmailId: sent.emailId, reason: null })
      .where(and(eq(agentMailItems.id, item.id), eq(agentMailItems.state, "sending")))
      .returning();
    // Another attempt saved it, or its agent was deleted meanwhile.
    if (!mine || !addressId) return;
    const { inside } = await teammatesAt(tx, orgId, recipients);
    const outsider = !recipients.every((a) => inside.has(a));
    if (item.threadId) {
      await tx
        .update(agentMailThreads)
        .set({
          // With nobody in it, it began with an email that didn't prove who wrote it: nobody goes on with it.
          participants: sql`case when cardinality(${agentMailThreads.participants}) = 0 then '{}' else
            (select array_agg(distinct p) from unnest(${agentMailThreads.participants}
              || ${sql.param(open, agentMailThreads.participants)}) p) end`,
          outsider: sql`${agentMailThreads.outsider} or ${outsider}`,
          lastAt: sql`greatest(${agentMailThreads.lastAt}, ${item.at.toISOString()}::timestamptz)`,
        })
        .where(eq(agentMailThreads.id, item.threadId));
      const [leftOut] = await tx
        .select({ id: agentMailItems.id })
        .from(agentMailItems)
        .where(and(eq(agentMailItems.threadId, item.threadId), sql`${LEFT_OUT} = any(${agentMailItems.flags})`))
        .limit(1);
      if (leftOut) await enqueue(tx, unansweredJob(item));
    } else {
      const [thread] = await tx
        .insert(agentMailThreads)
        .values({
          orgId,
          agentId,
          addressId,
          providerThreadId: sent.threadId ?? sent.emailId,
          participants: open,
          subject: item.subject,
          counterpart: item.toAddresses[0],
          outsider,
          lastAt: item.at,
        })
        .returning({ id: agentMailThreads.id });
      await tx.update(agentMailItems).set({ threadId: thread?.id }).where(eq(agentMailItems.id, item.id));
    }
    const kind = item.answersId ? "reply" : "send";
    await recordAudit(tx, {
      orgId,
      actor: { type: "agent", id: agentId },
      action: "mail.sent",
      target: { type: "agent_address", id: addressId },
      details: {
        kind,
        recipients,
        subject: oneLine(item.subject ?? ""),
        runId: item.runId,
        ...(item.attachments.length > 0 && { files: item.attachments.map(({ name }) => oneLine(name)) }),
      },
    });
    await recordOperatorEvent(tx, {
      type: "mail.sent",
      orgId,
      data: {
        agentId,
        runId: item.runId,
        kind,
        recipients: recipients.length,
        domains: [...new Set(recipients.map(addressDomain))],
      },
    });
  });
}

async function fail(db: Database, item: AgentMailItem, reason: string, message = notSent(reason)): Promise<SendResult> {
  if (OPERATORS_TO_FIX.has(reason))
    await enqueue(db, {
      orgId: null,
      kind: AGENT_MAIL_REFUSED_JOB,
      payload: { code: reason },
      dedupeKey: `${AGENT_MAIL_REFUSED_JOB}:${reason}:${new Date().toISOString().slice(0, 13)}`,
    });
  await db.transaction(async (tx) => {
    await lockAgentMail(tx, item);
    await failSends(tx, sql`i.id = ${item.id}`, reason);
  });
  return refused(message);
}

const refused = (message: string): SendResult => ({ state: "refused", message });
const LATER: SendResult = { state: "later" };

/** What became of an email; null while it is on its way out. */
const outcome = ({ state, reason }: AgentMailItem): SendResult | null =>
  state === "failed" ? refused(notSent(reason)) : state === "sending" ? null : { state: "sent" };

const notSent = (reason: string | null) =>
  reason && reason in STOPPED
    ? STOPPED[reason as keyof typeof STOPPED]
    : `The email did not go out (${reason ?? "failed"}). Sending the same again won't help.`;

/** What a run sent in the place of `mail`: to answer the same email, or as a new one to the same people. */
function inPlaceOf(runId: string, mail: OwnEmail) {
  const people = sql.param(everyone(mail), agentMailItems.toAddresses);
  return and(
    eq(agentMailItems.runId, runId),
    OUTGOING,
    mail.answers
      ? eq(agentMailItems.answersId, mail.answers.id)
      : sql`${agentMailItems.answersId} is null and ${recipientsSql} @> ${people} and ${recipientsSql} <@ ${people}`,
  );
}

/** This very email, when the run already sent it. */
async function sentAlready(db: Executor, runId: string, mail: Carried) {
  const [sent] = await db
    .select({ id: agentMailItems.id })
    .from(agentMailItems)
    .where(
      and(
        inPlaceOf(runId, mail),
        eq(agentMailItems.subject, mail.subject),
        eq(agentMailItems.text, mail.text),
        eq(agentMailItems.attachments, mail.files),
      ),
    )
    .limit(1);
  return sent ?? null;
}

/**
 * What this run had sent in the place of `mail` before it was cut off (its worker died, its job failed and ran again,
 * or another worker took over its live turn): the model may not know, and then writes it again in other words. Null
 * once the run was told.
 */
async function sentBeforeCut(db: Executor, runId: string, mail: OwnEmail) {
  const [cut] = await db
    .select({ seq: agentRunSteps.seq, at: agentRunSteps.createdAt })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.runId, runId),
        sql`(${agentRunSteps.kind} = 'error' and ${agentRunSteps.data}->>'reason' in ('recovered', 'retried')
          or ${agentRunSteps.kind} = 'context' and ${agentRunSteps.data}->>'turnTakenOver' = 'true')`,
      ),
    )
    .orderBy(desc(agentRunSteps.seq))
    .limit(1);
  if (!cut) return null;
  const [sent] = await db
    .select({ id: agentMailItems.id, text: agentMailItems.text })
    .from(agentMailItems)
    .where(and(inPlaceOf(runId, mail), lt(agentMailItems.at, cut.at)))
    .orderBy(desc(agentMailItems.at))
    .limit(1);
  if (!sent) return null;
  const [told] = await db
    .select({ id: agentRunSteps.id })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.runId, runId),
        gt(agentRunSteps.seq, cut.seq),
        eq(agentRunSteps.kind, "tool_result"),
        sql`${agentRunSteps.data}->'data'->>'sentId' = ${sent.id}::text`,
      ),
    )
    .limit(1);
  return told ? null : sent;
}

/**
 * Whether a later email of whoever wrote `answered` got its answer since the request `approvalId` was made: a yes that
 * comes after it would send them two. In a stranger's run only one that may say something from inside counts
 * (`MAY_SAY_INSIDE`): any other never said what the one that waits does.
 */
export async function answeredSince(
  db: Executor,
  approvalId: string,
  answered: AgentMailItem,
  stranger: boolean,
): Promise<boolean> {
  if (!answered.threadId) return false;
  const [later] = await db
    .select({ id: agentMailItems.id })
    .from(agentMailItems)
    .where(
      and(
        eq(agentMailItems.threadId, answered.threadId),
        OUTGOING,
        stranger ? MAY_SAY_INSIDE : undefined,
        sql`${answered.fromAddress} = any(${recipientsSql})`,
        sql`${agentMailItems.at} > (select a.created_at from ${approvals} a where a.id = ${approvalId}::uuid)`,
        sql`exists (select 1 from ${agentMailItems} l where l.id = ${agentMailItems.answersId}
          and l.at > ${answered.at.toISOString()}::timestamptz)`,
      ),
    )
    .limit(1);
  return !!later;
}

/** Whether the last email to `to` that left in this conversation says just this, with the same files (`fileIds`). */
export async function saysTheSame(
  db: Executor,
  threadId: string,
  to: string,
  text: string,
  fileIds: string[],
): Promise<boolean> {
  const [last] = await db
    .select({ text: agentMailItems.text, files: agentMailItems.attachments })
    .from(agentMailItems)
    .where(and(eq(agentMailItems.threadId, threadId), OUTGOING, sql`${to} = any(${recipientsSql})`))
    .orderBy(desc(agentMailItems.at))
    .limit(1);
  return last?.text === text && last.files.map(({ id }) => id).join() === fileIds.join();
}
