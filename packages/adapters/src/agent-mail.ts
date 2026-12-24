/**
 * Agents' own email addresses (ADR 0333), over the REST API of MillionSend (its cloud, or a server of yours): an
 * inbox per agent, all in one team, reached with one full access key.
 *
 * Such a key reads the content of held mail too, and sending a draft with it counts there as a person's approval.
 * So this adapter hands out no text, headers or files of an email that isn't clean or released, and whoever sends a
 * draft has to hold it first.
 */
import { simpleParser } from "mailparser";
import { arr, type Obj, obj, parseAddressList, str, toIsoDate } from "./composio-mail";
import { isUuid } from "./machine-protocol";
import { FileTooLargeError, type MailAddress, MailAuthError, MailError } from "./mail";
import { readCapped } from "./read-capped";
import { verifyStandardWebhook } from "./standard-webhooks";

const REQUEST_TIMEOUT_MS = 30_000;
const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
/** How long to wait for a request that is still running under the same key. */
const SAME_KEY_RETRY_MS = 5000;

/** Refusals that end by themselves: sending is paused there, or the same request is still running. */
const PASSING = new Set(["sending_paused", "team_suspended", "concurrent_idempotent_requests"]);
/**
 * Why MillionSend holds an agent's reply, when that is only its own idea of how much an agent may write alone. Every
 * other reason (a loop, a Reply-To that points elsewhere, a code that would leak) says the email itself is wrong.
 */
const RELEASABLE = new Set(["send_policy", "ramp"]);

/**
 * A call MillionSend refused or didn't answer. `code` is its own name for the refusal (`sending_paused`,
 * `all_recipients_suppressed`, `invalid_idempotent_request`, `validation_error`…) or one of ours: `unreachable`,
 * `inbox_missing` (the inbox a send goes out from is gone), `held_by_provider`, `draft_changed` (make it again),
 * `draft_closed` (rejected or expired there). A `retryable` send is repeated with the same key, so it never goes out twice.
 */
export class AgentMailError extends MailError {
  constructor(
    message: string,
    retryable: boolean,
    public readonly code: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message, retryable);
    this.name = "AgentMailError";
  }
}

export class AgentMailSignatureError extends Error {
  constructor() {
    super("Invalid agent email webhook signature");
    this.name = "AgentMailSignatureError";
  }
}

export type AgentMailVerdict = "pending" | "clean" | "suspicious" | "quarantined" | "released";

/** Who the sender is to the inbox. `known_thread` proves the thread, not the person. */
export type AgentMailTrust = "failed" | "owner" | "allowlisted" | "known_thread" | "external" | "unauthenticated";

export interface ReceivedMail {
  emailId: string;
  threadId: string;
  /** The verdict for the inbox asked about: another inbox of the same email may have another. */
  verdict: AgentMailVerdict;
  trust: AgentMailTrust;
  /** Why this inbox holds or held it (`phishing`, `injection`, `virus`…). */
  heldReason: string | null;
  authentication: { spf: string; dkim: string; dmarc: string };
  from: MailAddress;
  /** The From header names that one mailbox and no other. */
  soleFrom: boolean;
  /** As the headers say. */
  to: string[];
  cc: string[];
  replyTo: string[];
  subject: string;
  at: string;
  /** Lower-case names, a repeated header's values joined by newlines. Empty unless the verdict is clean or released. */
  headers: Record<string, string>;
  /** Without hidden text, quotes and signature where MillionSend could take them out. Null unless clean or released. */
  text: string | null;
  /** Empty unless the verdict is clean or released. */
  attachments: { id: string; name: string; size: number; contentType: string }[];
}

export interface ReceivedRef {
  emailId: string;
  /** Every inbox it reached, other workspaces' included. */
  inboxIds: string[];
  at: string;
}

export interface AgentMailSent {
  state: "sent";
  emailId: string;
  threadId: string | null;
}

/** MillionSend kept the reply as a draft: nothing went out. */
export interface AgentMailHeld {
  state: "held";
  draftId: string;
  reasons: string[];
  /** Whether a send our own rules allowed may go on with `sendDraft`; false: delete the draft. */
  releasable: boolean;
}

export type AgentMailEvent =
  | { kind: "received" | "held"; inboxId: string; emailId: string }
  | { kind: "delivered" | "complained"; emailId: string }
  | { kind: "bounced"; emailId: string; permanent: boolean }
  | { kind: "other" };

/** Recipients and content of a draft; `answers` makes it a reply in that thread. */
export interface AgentMailDraft {
  inboxId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  answers?: { threadId: string; emailId: string };
}

/** Every call may throw `MailAuthError` (the key is wrong) or `AgentMailError`. */
export interface AgentMail {
  readonly domain: string;
  /**
   * Creates it, or finds the one that already has this address. `fromNames`: what recipients see, the one wanted
   * first. MillionSend refuses a name that reads like an address, a link or a phone number: the next one is tried.
   */
  createInbox(i: { address: string; fromNames: string[] }): Promise<{ inboxId: string }>;
  renameInbox(inboxId: string, fromNames: string[]): Promise<void>;
  deleteInbox(address: string): Promise<void>;
  /** One email as this inbox got it; null when it is gone, or never reached it. */
  received(emailId: string, inboxId: string): Promise<ReceivedMail | null>;
  /** What every inbox of the team got since then, newest first, 100 at a time; `held`: only what is held. */
  receivedSince(q: { since: Date; held: boolean; after?: string }): Promise<{ items: ReceivedRef[]; next?: string }>;
  /** `not_found` for a file of an email this inbox didn't get, or whose verdict here isn't clean or released. */
  attachment(
    inboxId: string,
    emailId: string,
    attachmentId: string,
  ): Promise<{ filename: string; contentType: string; data: Uint8Array }>;
  /**
   * Answers one email by MillionSend's rules for agents. It goes to the email's Reply-To when it has one, and not to
   * its sender: unless `replyTo` is empty or `from` alone, use `createDraft`, which names its recipients. Held, it
   * takes the place of the unsent draft that already answers this email. `key`: once per email of ours.
   */
  reply(r: {
    inboxId: string;
    threadId: string;
    emailId: string;
    text: string;
    key: string;
  }): Promise<AgentMailSent | AgentMailHeld>;
  /** One unsent draft answers an email: a second one takes its place, with its own content. */
  createDraft(d: AgentMailDraft): Promise<{ draftId: string }>;
  /** Sends it past every rule there. `key` is another than its reply's. A draft already sent answers with its email. */
  sendDraft(d: { inboxId: string; draftId: string; key: string }): Promise<AgentMailSent>;
  deleteDraft(inboxId: string, draftId: string): Promise<void>;
  /** The last thing that happened to an email we sent (`sent`, `delivered`, `bounced`…); null when it is gone. */
  emailStatus(emailId: string): Promise<string | null>;
  /** Throws `AgentMailSignatureError`, or a `SyntaxError` for a signed body that isn't JSON. Only ids are read. */
  readWebhook(headers: Headers, rawBody: string): AgentMailEvent;
  /** MillionSend turns a webhook off after 20 deliveries in a row that failed. */
  keepWebhookOn(url: string): Promise<"on" | "reenabled" | "missing">;
}

interface Answer {
  status: number;
  data: Obj;
}

/** The id as a path segment: attachment ids come from a model, and a `..` would name another path. */
function idOf(id: string): string {
  const valid: boolean = isUuid(id);
  if (!valid) throw new AgentMailError(`${id.slice(0, 100)} is not an id of an email`, false, "not_found");
  return id;
}

function retryAfterMs(res: Response): number | undefined {
  const seconds = Number(res.headers.get("retry-after") ?? "");
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

const addressesOf = (value: unknown) => parseAddressList(value).map((a) => a.address);

/** The mailboxes the From headers name, their display names decoded; `values` as `headers` joins them. */
async function fromHeader(values: string): Promise<MailAddress[]> {
  const parsed = await Promise.all(
    values.split("\n").map((value) => simpleParser(Buffer.from(`From: ${value.replaceAll("\r", " ")}\r\n\r\n`))),
  );
  return parsed
    .flatMap((mail) => mail.from?.value ?? [])
    .flatMap((entry) => entry.group ?? [entry])
    .flatMap(({ address, name }) =>
      address ? [{ address: address.toLowerCase(), ...(name.trim() ? { name: name.trim() } : {}) }] : [],
    );
}

const WEBHOOK_KINDS = {
  "inbox.email.received": "received",
  "inbox.email.quarantined": "held",
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
} as const;

export function createAgentMail(options: {
  apiKey: string;
  baseUrl: string;
  webhookSecret: string;
  domain: string;
  fetch?: typeof fetch;
}): AgentMail {
  const http = options.fetch ?? fetch;
  const base = options.baseUrl.replace(/\/$/, "");

  async function reach(url: string, init: RequestInit): Promise<Response> {
    try {
      return await http(url, { ...init, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      // Never its message: Bun puts the whole address in it, and a download link opens the file without a key.
      const { code, name } = error as { code?: unknown; name?: string };
      const why = typeof code === "string" ? code : name;
      throw new AgentMailError(`could not reach MillionSend: ${why}`, true, "unreachable");
    }
  }

  /** One call's answer. A wrong key, a limit, a 5xx and no answer at all are thrown. */
  async function request(method: string, path: string, body?: unknown, key?: string): Promise<Answer> {
    const res = await reach(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(key === undefined ? {} : { "idempotency-key": key }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const parsed: unknown = await res.json().catch(() => undefined);
    // Taken, and the answer lost on its way: as good as no answer.
    if (res.ok && parsed === undefined) {
      throw new AgentMailError("MillionSend's answer could not be read", true, "unreachable");
    }
    const data = obj(parsed);
    if (res.status === 401) throw new MailAuthError("MillionSend refused the API key");
    if (res.status === 429 || res.status >= 500) {
      throw new AgentMailError(
        `MillionSend can't answer now (${res.status}) ${str(data.message) ?? ""}`.trim(),
        true,
        str(data.name) ?? "unavailable",
        retryAfterMs(res),
      );
    }
    return { status: res.status, data };
  }

  function refused({ status, data }: Answer): AgentMailError {
    const code = str(data.name) ?? `http_${status}`;
    return new AgentMailError(
      `MillionSend refused (${status} ${code}) ${str(data.message) ?? ""}`.trim(),
      PASSING.has(code),
      code,
      code === "concurrent_idempotent_requests" ? SAME_KEY_RETRY_MS : undefined,
    );
  }

  const ok = ({ status }: Answer) => status >= 200 && status <= 299;

  async function call(method: string, path: string, body?: unknown): Promise<Answer> {
    const answer = await request(method, path, body);
    if (!ok(answer)) throw refused(answer);
    return answer;
  }

  /** The id an answer must carry. */
  function idIn(data: Obj, ...fields: string[]): string {
    const id = fields.map((field) => data[field]).find(isUuid);
    if (!id) throw new AgentMailError("MillionSend answered without an id", true, "unreachable");
    return id;
  }

  /**
   * A POST under an inbox. Its 404 says in words alone whether the inbox, the email or the draft is missing, and only
   * an inbox can be made again.
   */
  async function post(inboxId: string, path: string, body?: unknown, key?: string): Promise<Answer> {
    const inbox = `/inboxes/${idOf(inboxId)}`;
    const answer = await request("POST", `${inbox}${path}`, body, key);
    if (answer.status === 404 && (await request("GET", inbox)).status === 404) {
      throw new AgentMailError("The inbox this goes out from no longer exists", true, "inbox_missing");
    }
    return answer;
  }

  /** The answer for the first name that isn't refused, or for the last one. */
  async function named(names: string[], attempt: (name: string) => Promise<Answer>): Promise<Answer> {
    let answer: Answer | undefined;
    for (const name of names) {
      answer = await attempt(name);
      if (answer.status !== 422) break;
    }
    if (!answer) throw new Error("no From name given");
    return answer;
  }

  /** A draft that went out, as the send it was. */
  const sentDraft = (data: Obj): AgentMailSent | null =>
    data.status === "sent" && isUuid(data.email_id)
      ? { state: "sent", emailId: data.email_id, threadId: str(data.thread_id) ?? null }
      : null;

  const sentOf = (data: Obj, ...fields: string[]): AgentMailSent => ({
    state: "sent",
    emailId: idIn(data, ...fields),
    threadId: str(data.thread_id) ?? null,
  });

  const draftChanged = () => new AgentMailError("The draft was sent or changed meanwhile", true, "draft_changed");

  async function received(emailId: string, inboxId: string): Promise<ReceivedMail | null> {
    // `cid`: without it every picture comes inside the HTML, which is not read.
    const answer = await request("GET", `/emails/receiving/${idOf(emailId)}?html_format=cid`);
    if (answer.status === 404) return null;
    if (!ok(answer)) throw refused(answer);
    const { data } = answer;
    const here = arr(data.inboxes)
      .map(obj)
      .find((i) => i.inbox_id === inboxId);
    if (!here) return null;
    const verdict = (str(here.verdict) ?? "pending") as AgentMailVerdict;
    const readable = verdict === "clean" || verdict === "released";
    let screening = obj(data.screening);
    if (data.inbox_id !== inboxId) {
      // That one is for the oldest inbox the email reached: this inbox's own is on its copy. Missing there (still
      // being checked, or just gone), the sender stays unproved.
      const path = `/inboxes/${idOf(inboxId)}/threads/${idIn(here, "thread_id")}/emails/${emailId}`;
      const own = await request("GET", `${path}?include_quarantined=true`);
      if (own.status !== 404 && !ok(own)) throw refused(own);
      screening = obj(own.data.screening);
    }
    const authentication = obj(data.authentication);
    const headers = obj(data.headers) as Record<string, string>;
    const address = (str(data.from) ?? "").toLowerCase();
    const senders = await fromHeader(str(headers.from) ?? "");
    return {
      emailId,
      threadId: idIn(here, "thread_id"),
      verdict,
      trust: (str(screening.sender_trust) ?? "unauthenticated") as AgentMailTrust,
      heldReason: str(screening.quarantine_reason) ?? null,
      authentication: {
        spf: str(authentication.spf) ?? "unknown",
        dkim: str(authentication.dkim) ?? "unknown",
        dmarc: str(authentication.dmarc) ?? "unknown",
      },
      from: senders.find((s) => s.address === address) ?? { address },
      soleFrom: senders.length === 1 && senders[0]?.address === address,
      to: addressesOf(data.to),
      cc: addressesOf(data.cc),
      replyTo: addressesOf(data.reply_to),
      subject: str(data.subject) ?? "",
      at: toIsoDate(data.created_at) ?? new Date(0).toISOString(),
      headers: readable ? headers : {},
      text: readable ? (str(data.extracted_text) ?? str(data.text) ?? "") : null,
      attachments: readable
        ? arr(data.attachments)
            .map(obj)
            .map((a) => ({
              id: str(a.id) ?? "",
              name: str(a.filename) ?? "attachment",
              size: typeof a.size === "number" ? a.size : 0,
              contentType: str(a.content_type) ?? "application/octet-stream",
            }))
        : [],
    };
  }

  return {
    domain: options.domain,

    async createInbox({ address, fromNames }) {
      const answer = await named(fromNames, (from_name) =>
        request("POST", "/inboxes", {
          email_address: address,
          from_name,
          kind: "agent",
          safety: {
            accept_from: "anyone",
            screening: true,
            extract_codes: false,
            send_policy: "reply_only",
            private_codes: true,
            // Our own limits decide: past this one MillionSend refuses a send before it makes the draft.
            send_cap: null,
          },
        }),
      );
      if (answer.status !== 409) {
        if (!ok(answer)) throw refused(answer);
        return { inboxId: idIn(answer.data, "id") };
      }
      const existing = await request("GET", `/inboxes/${encodeURIComponent(address)}`);
      // Held by another team, or deleted this moment.
      if (existing.status === 404) throw new AgentMailError(`${address} is taken`, true, "address_taken");
      if (!ok(existing)) throw refused(existing);
      return { inboxId: idIn(existing.data, "id") };
    },

    async renameInbox(inboxId, fromNames) {
      const answer = await named(fromNames, (from_name) =>
        request("PATCH", `/inboxes/${idOf(inboxId)}`, { from_name }),
      );
      if (!ok(answer)) throw refused(answer);
    },

    async deleteInbox(address) {
      const inbox = await request("GET", `/inboxes/${encodeURIComponent(address)}`);
      if (inbox.status === 404) return;
      if (!ok(inbox)) throw refused(inbox);
      const deleted = await request("DELETE", `/inboxes/${idIn(inbox.data, "id")}`);
      if (deleted.status !== 404 && !ok(deleted)) throw refused(deleted);
    },

    received,

    async receivedSince({ since, held, after }) {
      const query = new URLSearchParams({ since: since.toISOString(), limit: "100" });
      if (held) query.set("quarantined", "true");
      if (after) query.set("after", after);
      const { data } = await call("GET", `/emails/receiving?${query}`);
      const items = arr(data.data)
        .map(obj)
        .map((row) => ({
          emailId: idIn(row, "id"),
          inboxIds: arr(row.inboxes)
            .map((i) => obj(i).inbox_id)
            .filter(isUuid),
          at: toIsoDate(row.created_at) ?? new Date(0).toISOString(),
        }));
      const last = items.at(-1);
      return { items, ...(data.has_more === true && last ? { next: last.emailId } : {}) };
    },

    async attachment(inboxId, emailId, attachmentId) {
      // The key opens every inbox's files, held ones too, and the ids come from a model.
      const mail = await received(emailId, inboxId);
      if (!mail?.attachments.some((a) => a.id === attachmentId)) {
        throw new AgentMailError("This inbox has no such file", false, "not_found");
      }
      const { data } = await call("GET", `/emails/receiving/${idOf(emailId)}/attachments/${idOf(attachmentId)}`);
      const url = str(data.download_url) ?? "";
      // Signed, so it takes no key: one that leaves MillionSend's API is not followed.
      if (!url.startsWith(`${base}/`)) {
        throw new AgentMailError("MillionSend gave a download link outside its API", false, "bad_link");
      }
      const res = await reach(url, {});
      // An email with a virus in it answers 410 here, released or not.
      if (!res.ok) {
        const code = str(obj(await res.json().catch(() => ({}))).name) ?? `http_${res.status}`;
        const passing = res.status === 429 || res.status >= 500;
        throw new AgentMailError(`MillionSend didn't give the file (${res.status} ${code})`, passing, code);
      }
      let bytes: Uint8Array | null;
      try {
        bytes = await readCapped(res, ATTACHMENT_MAX_BYTES);
      } catch {
        throw new AgentMailError("The file stopped coming halfway", true, "unreachable");
      }
      if (!bytes) throw new FileTooLargeError(ATTACHMENT_MAX_BYTES);
      return {
        filename: str(data.filename) ?? "attachment",
        contentType: str(data.content_type) ?? "application/octet-stream",
        data: bytes,
      };
    },

    async reply({ inboxId, threadId, emailId, text, key }) {
      const path = `/threads/${idOf(threadId)}/emails/${idOf(emailId)}/reply`;
      const answer = await post(inboxId, path, { text }, key);
      if (!ok(answer)) throw refused(answer);
      const { status, data } = answer;
      if (status !== 202) return sentOf(data, "email_id", "id");
      // A repeated key answers with the held draft as it is now, sent since then perhaps.
      const sent = sentDraft(data);
      if (sent) return sent;
      const reasons = arr(data.approval_reasons).map(String);
      return {
        state: "held",
        draftId: idIn(data, "id"),
        reasons,
        releasable: reasons.length > 0 && reasons.every((reason) => RELEASABLE.has(reason)),
      };
    },

    async createDraft({ inboxId, to, cc, bcc, subject, text, answers }) {
      const content = { to, cc, bcc, subject, text };
      const made = await post(inboxId, "/drafts", {
        ...content,
        ...(answers ? { thread_id: idOf(answers.threadId), reply_to_email_id: idOf(answers.emailId) } : {}),
      });
      if (!ok(made)) throw refused(made);
      const draftId = idIn(made.data, "id");
      if (made.status === 200) {
        // The unsent one that already answers this email, as it was.
        const path = `/inboxes/${idOf(inboxId)}/drafts/${draftId}`;
        const patched = await request("PATCH", path, { ...content, attachments: null });
        if (patched.status === 409) {
          throw draftChanged();
        }
        if (!ok(patched)) throw refused(patched);
      }
      return { draftId };
    },

    async sendDraft({ inboxId, draftId, key }) {
      const draft = `/drafts/${idOf(draftId)}`;
      const answer = await post(inboxId, `${draft}/send`, undefined, key);
      if (answer.status === 409 && answer.data.name === "validation_error") {
        const { data } = await call("GET", `/inboxes/${idOf(inboxId)}${draft}`);
        const sent = sentDraft(data);
        if (sent) return sent;
        if (data.status === "draft" || data.status === "pending_approval") throw draftChanged();
        throw new AgentMailError(`The draft is ${str(data.status) ?? "closed"} at MillionSend`, false, "draft_closed");
      }
      if (answer.status === 202) {
        throw new AgentMailError("MillionSend held an email sent with a full access key", false, "held_by_provider");
      }
      if (!ok(answer)) throw refused(answer);
      return sentOf(answer.data, "email_id");
    },

    async deleteDraft(inboxId, draftId) {
      const answer = await request("DELETE", `/inboxes/${idOf(inboxId)}/drafts/${idOf(draftId)}`);
      if (answer.status !== 404 && !ok(answer)) throw refused(answer);
    },

    async emailStatus(emailId) {
      const answer = await request("GET", `/emails/${idOf(emailId)}`);
      if (answer.status === 404) return null;
      if (!ok(answer)) throw refused(answer);
      return str(answer.data.last_event) ?? null;
    },

    readWebhook(headers, rawBody) {
      if (!verifyStandardWebhook(options.webhookSecret, headers, rawBody)) throw new AgentMailSignatureError();
      const payload = obj(JSON.parse(rawBody));
      const data = obj(payload.data);
      const type = str(payload.type) ?? "";
      const kind = Object.hasOwn(WEBHOOK_KINDS, type) ? WEBHOOK_KINDS[type as keyof typeof WEBHOOK_KINDS] : null;
      const { email_id: emailId, inbox_id: inboxId } = data;
      if (!kind || !isUuid(emailId)) return { kind: "other" };
      if (kind === "received" || kind === "held")
        return isUuid(inboxId) ? { kind, inboxId, emailId } : { kind: "other" };
      if (kind === "bounced") return { kind, emailId, permanent: obj(data.bounce).type === "Permanent" };
      return { kind, emailId };
    },

    async keepWebhookOn(url) {
      // ponytail: one page of 100; a team with more webhooks than that may read "missing".
      const { data } = await call("GET", "/webhooks?limit=100");
      const ours = arr(data.data)
        .map(obj)
        .filter((w) => w.endpoint === url);
      if (ours.length === 0) return "missing";
      const off = ours.filter((w) => w.status !== "enabled");
      if (off.length < ours.length) return "on";
      await call("PATCH", `/webhooks/${idIn(off[0] ?? {}, "id")}`, { status: "enabled" });
      return "reenabled";
    },
  };
}
