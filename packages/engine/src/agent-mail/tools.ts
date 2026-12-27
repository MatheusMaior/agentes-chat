import {
  AGENT_MAIL_FILES_MAX_BYTES,
  AgentMailError,
  FileTooLargeError,
  MailAuthError,
  MailError,
  type PubSub,
} from "@agenteschat/adapters";
import { and, desc, type Executor, eq, gte, ne, or, type SQL, schema, sql } from "@agenteschat/db";
import type { ArtifactDeps } from "../artifacts";
import {
  fedByInbound,
  fedByWebhook,
  mailFed,
  mailWriterLeft,
  type RunAuthority,
  runAuthorityById,
  strangerMail,
  UUID,
} from "../authority";
import { sha256 } from "../crypto";
import { plainLines, stripInvisible } from "../email/inert";
import { publishListChanged } from "../events";
import { saveMailAttachment } from "../mail/attachment";
import { cardFiles, fileIdsArg, fileIdsOf, filesToAttach, withFilesWords } from "../mail/files";
import { type MailPreviewFile, mailDetail, withoutReplyPrefix } from "../mail/preview";
import { isEmailAddress, oneLine } from "../mail/text";
import { runReadOutsideById } from "../outside";
import { approvalsLevelOf } from "../tools/run-policy";
import type { CallCheck, ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { untrustedBlock } from "../untrusted";
import { type AgentAddress, agentMailFor } from "./addresses";
import { isGoneThread } from "./domains";
import { type AgentMailItem, distinctAddresses, forWriterOf, mailLines, mailPart, teammatesAt } from "./ingest";
import { answersTooFast, emailHealth, OUTGOING, recipientsSql, sendLimitReached } from "./limits";
import { checksForYou } from "./prompt";
import { ASIDE_UNTOLD, checksLine, ownMailNow, setAside } from "./self";
import {
  answeredSince,
  everyone,
  type OwnEmail,
  pausedWhy,
  type SendResult,
  STOPPED,
  saysTheSame,
  sendOwnEmail,
  sendStopped,
  signed,
} from "./send";

const { agentAddresses, agentMailItems, agentMailThreads, agents, organizations } = schema;

const RECIPIENTS_MAX = 10;
const THREAD_EMAILS = 30;
const THREAD_CHARS = 40_000;
const EMAIL_CHARS = 20_000;
const SNIPPET_CHARS = 400;
/** How far back a search tells of emails set aside, unless it says since when. */
const ASIDE_MS = 7 * 24 * 3600_000;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown) => distinctAddresses(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
const refuse = (message: string): CallCheck => ({ ok: false, message });

const ID = { type: "string", minLength: 1, maxLength: 100 };
const PEOPLE = { type: "array", items: { type: "string", maxLength: 320 }, maxItems: RECIPIENTS_MAX };
const BODY = {
  type: "string",
  minLength: 1,
  maxLength: 50_000,
  description: "Plain text. Your name and the workspace's are added at the end.",
};
const NO_EMAIL = "There is no such email here.";
const WRITER_LEFT = "Whoever wrote this email is no longer in the workspace: don't answer it.";
const ANSWERED_SINCE =
  "A later email of theirs was answered since this was asked, so it was not sent. If something in it is still missing, answer their newest email.";
const TOO_FAST =
  "Too many answers in this conversation in a short time. End your turn: the next email may be answered later.";

/** An email as a call would send it, and the address it leaves from. */
type Planned = OwnEmail & { from: string };

/** The run a call belongs to, as the email tools read it. */
interface Reader {
  ctx: ToolContext;
  authority: RunAuthority | null;
  /** The email behind an outsider's run: all that run reads is its conversation. */
  outsideItem: string | null;
}

/** The agent's emails this run may read. Never a held one; in an outsider's run, only what its writer may get. */
function readable({ ctx, outsideItem }: Reader): SQL {
  const its = and(eq(agentMailItems.agentId, ctx.agentId), ne(agentMailItems.state, "held")) as SQL;
  if (!outsideItem) return its;
  return and(
    its,
    sql`${agentMailItems.threadId} = (select i.thread_id from ${agentMailItems} i where i.id = ${outsideItem}::uuid)`,
    or(forWriterOf(outsideItem), eq(agentMailItems.runId, ctx.runId), sql`${agentMailItems.id} = ${outsideItem}::uuid`),
  ) as SQL;
}

async function emailOf(reader: Reader, id: string): Promise<AgentMailItem | null> {
  if (!UUID.test(id)) return null;
  const [item] = await reader.ctx.db
    .select()
    .from(agentMailItems)
    .where(and(readable(reader), eq(agentMailItems.id, id)));
  return item ?? null;
}

/** Whether an email is of a conversation whose address was removed with its domain (`isGoneThread`). */
async function isGone(db: Executor, { threadId }: AgentMailItem): Promise<boolean> {
  if (!threadId) return false;
  const [thread] = await db
    .select({ providerThreadId: agentMailThreads.providerThreadId })
    .from(agentMailThreads)
    .where(eq(agentMailThreads.id, threadId));
  return !!thread && isGoneThread(thread);
}

/** An email for the model, its words from `start`: an outsider's as data, the agent's own as they are. */
function shown(item: AgentMailItem, max: number, start = 0): string {
  // Cut already, its end saying how to read on: the block's own cut would take that away.
  if (item.direction === "in") return untrustedBlock("email", mailLines(item, max, start), max * 2 + 1000);
  const to = [...item.toAddresses, ...item.ccAddresses].join(", ");
  const state = item.state === "failed" ? "not sent" : item.state;
  const files = item.attachments.map(({ name }) => oneLine(name)).join("; ");
  return `You wrote to ${to} (${state}, ${item.at.toISOString()})\nSubject: ${oneLine(item.subject ?? "", 500)}${files && `\nAttachments: ${files}`}\n\n${mailPart(item, max, start)}`;
}

/** Whether every one of `recipients` is a colleague, or got an email of this agent that a person approved. */
async function known(db: Executor, { orgId, agentId }: ToolContext, recipients: string[]): Promise<boolean> {
  const { inside } = await teammatesAt(db, orgId, recipients);
  for (const address of recipients) {
    if (inside.has(address)) continue;
    const [approved] = await db
      .select({ id: agentMailItems.id })
      .from(agentMailItems)
      .where(
        and(
          eq(agentMailItems.agentId, agentId),
          OUTGOING,
          sql`${agentMailItems.approvalId} is not null and ${recipientsSql} @> array[${address}]`,
        ),
      )
      .limit(1);
    if (!approved) return false;
  }
  return true;
}

/** An agent's own email (ADR 0333): built in, the switch of its address the only grant. */
export function createAgentMailToolSource({
  artifacts,
  pubsub,
}: {
  artifacts?: ArtifactDeps;
  pubsub?: PubSub;
} = {}): ToolSource {
  return {
    name: "agent-mail",
    async tools(ctx, run) {
      if (!agentMailFor(ctx.orgId)) return [];
      const [own] = await ctx.db
        .select({ address: agentAddresses, agent: agents.name, workspace: organizations.name })
        .from(agentAddresses)
        .innerJoin(agents, eq(agents.id, agentAddresses.agentId))
        .innerJoin(organizations, eq(organizations.id, agentAddresses.orgId))
        .where(and(eq(agentAddresses.agentId, ctx.agentId), agentAddresses.isCurrent));
      // One whose inbox is being made has them too: an email it may send now leaves once the inbox is there.
      if (!own?.address.enabled || own.address.state === "failed") return [];
      const authority = run ? await run.authority : await runAuthorityById(ctx.db, ctx.orgId, ctx.runId);
      const stranger = strangerMail(authority);
      // An integration app's message, a widget's refresh, a mission's thread: none of them writes to people.
      if (authority?.kind === "unattended" && authority.reason === "app" && !mailFed(authority)) return [];
      if (authority?.kind === "routine" && authority.brief?.widget) return [];
      if (!mailFed(authority) && (await run?.mission?.())) return [];
      const outsideItem = stranger && mailFed(authority) ? authority.mail.itemId : null;
      const paused = mailFed(authority) ? await emailHealth(ctx.db, ctx.orgId) : null;
      return ownMailTools({
        reader: { ctx, authority, outsideItem },
        address: own.address,
        names: own,
        artifacts,
        pubsub,
        closed: paused?.status === "paused" ? ` You can't send now: ${pausedWhy(paused)}` : "",
      });
    },
  };
}

function ownMailTools(o: {
  reader: Reader;
  address: AgentAddress;
  names: { agent: string; workspace: string };
  artifacts?: ArtifactDeps;
  pubsub?: PubSub;
  /** Added to what the senders say of themselves: why they can't send now. */
  closed: string;
}): ToolDefinition[] {
  const { reader, address, names } = o;
  const { authority } = reader;
  const stranger = reader.outsideItem !== null;
  // Who was set aside is the workspace's to know: never in a run somebody outside feeds.
  const tellsAside = !stranger && authority !== null && !fedByWebhook(authority) && !fedByInbound(authority);

  const make = (
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    rest: Pick<ToolDefinition, "execute"> & Partial<ToolDefinition>,
  ): ToolDefinition => ({
    name: `mail_own_${name}`,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    scope: "",
    ...rest,
  });

  const search = make(
    "search",
    "Search the emails of your own address, newest first: also a sign-up or sign-in code or link sent to it. The answer starts with the address you have now.",
    {
      query: { type: "string", maxLength: 200, description: "Words in the subject or the text." },
      from: { type: "string", maxLength: 320, description: "An address, or part of one." },
      since: { type: "string", maxLength: 40, description: "Only emails after this date and time (ISO 8601)." },
      limit: { type: "integer", minimum: 1, maximum: 20 },
    },
    [],
    {
      readsOutside: true,
      execute: async (input, { db, orgId, agentId }) => {
        const has = (words: unknown, columns: SQL) =>
          str(words).trim()
            ? sql`position(lower(${str(words).trim()}) in lower(concat_ws(' ', ${columns}))) > 0`
            : undefined;
        const since = str(input.since) ? new Date(str(input.since)) : null;
        if (since && Number.isNaN(since.getTime())) return { content: "since is not a date.", isError: true };
        const items = await db
          .select()
          .from(agentMailItems)
          .where(
            and(
              readable(reader),
              has(input.query, sql`${agentMailItems.subject}, ${agentMailItems.text}`),
              has(input.from, sql`${agentMailItems.fromAddress}, ${agentMailItems.fromName}`),
              since ? gte(agentMailItems.at, since) : undefined,
            ),
          )
          .orderBy(desc(agentMailItems.at))
          .limit(typeof input.limit === "number" ? input.limit : 10);
        const own = await ownMailNow(db, { id: agentId, orgId });
        // Whatever words it looked for: a match would tell something of what they say.
        const aside = tellsAside
          ? await setAside(
              db,
              agentId,
              gte(agentMailItems.at, since ?? new Date(Date.now() - ASIDE_MS)),
              str(input.from).trim(),
            )
          : ASIDE_UNTOLD;
        const found = items.map((item) => `Thread id: ${item.threadId ?? "none yet"}\n${checked(item, snippet(item))}`);
        return {
          content: [own, ...(found.length > 0 ? found : ["No emails found."]), aside].filter(Boolean).join("\n\n"),
        };
      },
    },
  );

  const read = make(
    "read",
    "Read one email thread of your own address, oldest first. To read on in one long email of it, give email_id and start.",
    {
      thread_id: ID,
      email_id: ID,
      start: { type: "integer", minimum: 0, description: "Where to go on in that email's text, as its cut says." },
    },
    ["thread_id"],
    {
      readsOutside: true,
      execute: async (input, { db, agentId }) => {
        const threadId = str(input.thread_id);
        const emailId = str(input.email_id);
        const start = typeof input.start === "number" ? input.start : 0;
        if (start > 0 && !emailId) return { content: "Give email_id with start.", isError: true };
        if (emailId) {
          const item = await emailOf(reader, emailId);
          if (item?.threadId !== threadId) return { content: NO_EMAIL, isError: true };
          if (start > 0 && start >= (item.text ?? "").length)
            return { content: "This email's text ends before that.", isError: true };
          return { content: checked(item, shown(item, EMAIL_CHARS, start), stranger) };
        }
        const newest = !UUID.test(threadId)
          ? []
          : await db
              .select()
              .from(agentMailItems)
              .where(and(readable(reader), eq(agentMailItems.threadId, threadId)))
              .orderBy(desc(agentMailItems.at), desc(agentMailItems.id))
              .limit(THREAD_EMAILS);
        if (newest.length === 0) return { content: "There is no such thread here.", isError: true };
        const max = Math.max(1000, Math.min(EMAIL_CHARS, Math.floor(THREAD_CHARS / newest.length)));
        const emails = newest.reverse().map((item) => checked(item, shown(item, max), stranger));
        const aside = tellsAside ? await setAside(db, agentId, eq(agentMailItems.threadId, threadId)) : null;
        return { content: [...emails, ...(aside ? [aside] : [])].join("\n\n") };
      },
    },
  );

  const files = o.artifacts;
  const attachment = files
    ? make(
        "attachment",
        "Save one attachment of an email to your own address as a file (returns the file's id and what is in it).",
        { email_id: ID, attachment_id: ID },
        ["email_id", "attachment_id"],
        {
          readsOutside: true,
          execute: async (input, ctx) => {
            const item = await emailOf(reader, str(input.email_id));
            const mail = agentMailFor(ctx.orgId);
            const [got] = item?.addressId
              ? await ctx.db
                  .select({ inboxId: agentAddresses.inboxId, address: agentAddresses.address })
                  .from(agentAddresses)
                  .where(eq(agentAddresses.id, item.addressId))
              : [];
            const has = item?.direction === "in" && item.attachments.some((a) => a.id === str(input.attachment_id));
            if (!mail || !has || !item.providerEmailId || !got?.inboxId)
              return { content: "There is no such file here.", isError: true };
            if (await isGone(ctx.db, item))
              return { content: "Its files are gone with the address it was sent to.", isError: true };
            try {
              // Not held here, whatever the mail service still thinks of it.
              const file = await mail.attachment(got.inboxId, item.providerEmailId, str(input.attachment_id), {
                suspicious: true,
              });
              return await saveMailAttachment(files, ctx, file, got.address);
            } catch (error) {
              return fileFailure(error);
            }
          },
        },
      )
    : null;

  // ── Sending ──────────────────────────────────────────────────────────────

  /** What each call checked would send, for its card. */
  const planned = new Map<string, Planned & { files: MailPreviewFile[] }>();
  const callOf = ({ email_id, to, cc, bcc, subject, body, file_ids }: Record<string, unknown>) =>
    JSON.stringify([email_id, to, cc, bcc, subject, body, file_ids]);
  /** What it attaches; a string: why it can't. Whoever is outside hears nothing of a file they name. */
  const toAttach = (input: Record<string, unknown>, ctx: ToolContext) =>
    files ? filesToAttach(files, ctx, input, AGENT_MAIL_FILES_MAX_BYTES, stranger) : [];

  const plan = async (verb: "send" | "reply", input: Record<string, unknown>): Promise<Planned | string> => {
    const rest = {
      cc: list(input.cc),
      bcc: list(input.bcc),
      text: signed(str(input.body), names.agent, names.workspace),
    };
    if (verb === "send")
      return {
        addressId: address.id,
        from: address.address,
        to: list(input.to),
        subject: oneLine(stripInvisible(str(input.subject)), 500),
        answers: null,
        ...rest,
      };
    const email = await emailOf(reader, str(input.email_id));
    if (email?.direction !== "in" || !email.addressId || !email.fromAddress) return NO_EMAIL;
    if (await isGone(reader.ctx.db, email)) return STOPPED.address_gone;
    // From the address they wrote to, which may be one the agent had before.
    const [own] = await reader.ctx.db
      .select({ address: agentAddresses.address })
      .from(agentAddresses)
      .where(eq(agentAddresses.id, email.addressId));
    return {
      addressId: email.addressId,
      from: own?.address ?? address.address,
      to: [email.fromAddress],
      subject: oneLine(`Re: ${withoutReplyPrefix(email.subject ?? "")}`, 500),
      answers: email,
      ...rest,
    };
  };

  const checkCall =
    (verb: "send" | "reply") =>
    async (input: Record<string, unknown>, ctx: ToolContext): Promise<CallCheck> => {
      const now = new Date();
      const email = await plan(verb, input);
      if (typeof email === "string") return refuse(email);
      const recipients = everyone(email);
      if (!plainLines(str(input.body)).trim()) return refuse("Write the email in body.");
      if (email.to.length === 0) return refuse("Give at least one address in to.");
      const invalid = recipients.find((a) => !isEmailAddress(a) || stripInvisible(a) !== a);
      if (invalid) return refuse(`"${oneLine(invalid, 80)}" is not an email address.`);
      if (recipients.length > RECIPIENTS_MAX) return refuse(`An email goes to at most ${RECIPIENTS_MAX} people.`);
      // It may have joined the run of somebody who is still here, which `senderLeft` says nothing of.
      const { answers } = email;
      const memberId = mailFed(authority) && !ctx.approved && answers?.internal ? answers.memberId : null;
      if (memberId && (await mailWriterLeft(ctx.db, ctx.orgId, { memberId }))) return refuse(WRITER_LEFT);
      const stopped = await sendStopped(ctx.db, email.addressId, now);
      if (stopped) return refuse(stopped.message);
      const limit = await sendLimitReached(ctx.db, ctx, recipients, now);
      if (limit) return refuse(limit);
      if (ctx.approvalId && answers && (await answeredSince(ctx.db, ctx.approvalId, answers, stranger)))
        return refuse(ANSWERED_SINCE);
      const threadId = answers?.threadId;
      if (threadId) {
        if (await saysTheSame(ctx.db, threadId, email.to[0] ?? "", email.text, fileIdsOf(input)))
          return refuse("You just sent these same words in this conversation. Don't repeat them.");
        // Where nothing asks a person, waiting is the only brake.
        const alone = !ctx.approved && !stranger && authority?.kind !== "person";
        if (alone && (await answersTooFast(ctx.db, threadId, now)) && (await level(ctx)) === "never")
          return refuse(TOO_FAST);
      }
      // Once approved, `execute` holds them to what the card named.
      const attached = ctx.approved ? [] : await toAttach(input, ctx);
      if (typeof attached === "string") return refuse(attached);
      planned.set(callOf(input), { ...email, files: cardFiles(attached) });
      return { ok: true };
    };

  /**
   * What goes out with nobody asked: an answer to who wrote, or a person's own request to someone they know. A
   * stranger's run is asked first whether it may hold something from inside (`holdsInside`, by the gateway). Never an
   * email with files: what is in them shows in no word of it, so a person sees which ones leave.
   */
  const asksNobody = (verb: "send" | "reply") => async (input: Record<string, unknown>) => {
    const { ctx } = reader;
    if (fileIdsOf(input).length > 0) return false;
    if ((await level(ctx)) === "always") return false;
    const email = await plan(verb, input);
    if (typeof email === "string") return false;
    if (mailFed(authority)) {
      const { answers } = email;
      return (
        answers !== null &&
        (answers.runId === ctx.runId || answers.id === authority.mail.itemId) &&
        email.cc.length + email.bcc.length === 0 &&
        answers.replyTo.every((a) => a === answers.fromAddress) &&
        !(answers.threadId && (await answersTooFast(ctx.db, answers.threadId, new Date())))
      );
    }
    return (
      authority?.kind === "person" &&
      !authority.answerOnly &&
      !(await runReadOutsideById(ctx.db, ctx.orgId, ctx.runId)) &&
      (await known(ctx.db, ctx, everyone(email)))
    );
  };

  const describe = (verb: "send" | "reply") => (input: Record<string, unknown>) => {
    const email = planned.get(callOf(input));
    const to = email ? everyone(email).join(", ") : list(input.to).join(", ");
    const subject = email?.subject ?? str(input.subject);
    const original = email?.answers;
    return {
      title: `${verb === "reply" ? "Reply by email to" : "Send email to"} ${to}: "${oneLine(subject, 120)}"${withFilesWords(email?.files ?? [])}`,
      detail: mailDetail({
        from: email?.from ?? address.address,
        to: email?.to ?? list(input.to),
        cc: email?.cc ?? list(input.cc),
        bcc: email?.bcc ?? list(input.bcc),
        subject,
        body: email?.text ?? signed(str(input.body), names.agent, names.workspace),
        original: original ? { subject: original.subject ?? "", from: original.fromAddress } : null,
        files: email?.files ?? [],
      }),
    };
  };

  const execute = (verb: "send" | "reply") => async (input: Record<string, unknown>, ctx: ToolContext) => {
    const email = await plan(verb, input);
    if (typeof email === "string") return { content: email, isError: true };
    const result = await sendOwnEmail(
      ctx.db,
      {
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        runId: ctx.runId,
        // What it sends too: a model server that names calls by their place gives two emails of a run one id.
        key: sha256(JSON.stringify([ctx.runId, ctx.toolUseId ?? crypto.randomUUID(), verb, callOf(input)])),
        approvalId: ctx.approvalId,
      },
      email,
      () => toAttach(input, ctx),
    );
    // Refused too: one the provider turned down is in Sent.
    await publishListChanged(o.pubsub, ctx.orgId, "email");
    return said(result, email);
  };

  const sender = (verb: "send" | "reply"): Pick<ToolDefinition, "execute"> & Partial<ToolDefinition> => ({
    sensitive: true,
    repeats: true,
    asksNobody: asksNobody(verb),
    checkCall: checkCall(verb),
    describe: describe(verb),
    execute: execute(verb),
  });
  const attachable = files ? { file_ids: fileIdsArg(AGENT_MAIL_FILES_MAX_BYTES) } : {};
  const reply = make(
    "reply",
    `Answer one email that reached your own address. It goes to whoever wrote it, from the address they wrote to.${o.closed}`,
    { email_id: ID, body: BODY, cc: PEOPLE, bcc: PEOPLE, ...attachable },
    ["email_id", "body"],
    sender("reply"),
  );
  const send = make(
    "send",
    `Write a new email from your own address. To answer one, use mail_own_reply.${o.closed}`,
    {
      to: PEOPLE,
      cc: PEOPLE,
      bcc: PEOPLE,
      subject: { type: "string", minLength: 1, maxLength: 500 },
      body: BODY,
      ...attachable,
    },
    ["to", "subject", "body"],
    sender("send"),
  );

  return [...(stranger ? [] : [search]), read, ...(attachment ? [attachment] : []), reply, send];
}

const level = (ctx: ToolContext) => approvalsLevelOf(ctx.db, ctx.orgId, ctx.agentId);

/** An email for the model with what its checks found above it; the agent's own as it is. */
const checked = (item: AgentMailItem, text: string, stranger = false) =>
  item.direction === "in" ? `${stranger ? checksForYou(checksLine(item)) : checksLine(item)}\n${text}` : text;

/** A search result: enough of the text to hold a code. */
const snippet = (item: AgentMailItem) =>
  item.direction === "in"
    ? untrustedBlock("email", mailLines({ ...item, text: oneLine(item.text ?? "", SNIPPET_CHARS) }))
    : shown({ ...item, text: oneLine(item.text ?? "", SNIPPET_CHARS) }, SNIPPET_CHARS);

function said(result: SendResult, email: OwnEmail): ToolOutput {
  const to = everyone(email).join(", ");
  if (result.state === "sent") return { content: `Sent "${oneLine(email.subject, 120)}" to ${to}.` };
  if (result.state === "later")
    return { content: "The email could not leave yet. It goes out by itself shortly. Do not send it again." };
  return { content: result.message, isError: true, ...(result.sentId && { data: { sentId: result.sentId } }) };
}

function fileFailure(error: unknown): ToolOutput {
  if (error instanceof FileTooLargeError)
    return { content: "The file is too large to open (10 MB at most).", isError: true };
  if (error instanceof AgentMailError && error.code === "email_blocked")
    return { content: "The file has a virus, so it can't be opened.", isError: true };
  if (error instanceof MailError || error instanceof MailAuthError)
    return { content: "The file can't be opened right now. Try again later.", isError: true };
  throw error;
}
