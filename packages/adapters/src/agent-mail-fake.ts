import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  type AgentMail,
  type AgentMailTrust,
  type AgentMailVerdict,
  createAgentMail,
  EXTRACTED_MAX,
} from "./agent-mail";
import type { DomainDns } from "./domain-dns";

interface FakeInbox {
  id: string;
  address: string;
  fromName: string | null;
  kind: string;
  safety: Record<string, unknown>;
}

interface FakeDomain {
  id: string;
  name: string;
  region: string;
  /** Another at every add. */
  key: string;
  verified: boolean;
  /** MillionSend gave up on it: no look at its DNS verifies it any more. */
  failed: boolean;
  receiving: boolean;
  createdAt: Date;
}

interface FakeReceived {
  id: string;
  /** Each inbox it reached, the oldest first, with its thread, verdict and sender's trust there. */
  inboxes: { inbox_id: string; thread_id: string; verdict: AgentMailVerdict; trust: AgentMailTrust }[];
  at: Date;
  from: string;
  to: string[];
  cc: string[];
  replyTo: string[];
  subject: string;
  text: string;
  html: string | null;
  heldReason: string | null;
  reasons: string[];
  authentication: { spf: string; dkim: string; dmarc: string };
  headers: Record<string, string>;
  attachments: { id: string; name: string; contentType: string; data: Uint8Array }[];
  virus: boolean;
}

/** A file on an email that leaves, as it came over the wire. */
interface FakeFile {
  filename: string;
  /** Base64. */
  content: string;
  content_type: string;
}

/** An email that left, as whoever got it would see it. */
export interface FakeSentEmail {
  id: string;
  inboxId: string;
  threadId: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  attachments: FakeFile[];
  /** Sent as a draft, so past MillionSend's own rules. */
  approved: boolean;
  /** `queued` while MillionSend itself still holds it. */
  lastEvent: string;
  at: Date;
}

interface FakeDraft {
  id: string;
  inboxId: string;
  threadId: string | null;
  answers: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string | null;
  text: string | null;
  attachments: FakeFile[];
  status: "draft" | "pending_approval" | "sent" | "rejected" | "expired";
  reasons: string[];
  emailId: string | null;
}

export interface FakeDelivery {
  /** Addresses of our inboxes it is delivered to; the To header says the same unless `toHeader` does. */
  to: string | string[];
  /** The From header: `Bia <bia@example.com>`. */
  from: string;
  subject?: string;
  text?: string;
  /** It came as HTML too, which says the same. */
  html?: string;
  toHeader?: string[];
  cc?: string[];
  replyTo?: string[];
  /** MillionSend's thread it lands in, as when it quotes one; left out, a new one in each inbox. */
  threadId?: string;
  verdict?: AgentMailVerdict;
  /** A verdict of its own for some addresses. */
  verdicts?: Record<string, AgentMailVerdict>;
  trust?: AgentMailTrust;
  /** A trust of its own for some addresses. */
  trusts?: Record<string, AgentMailTrust>;
  /** Told where the verdict is quarantined or released. */
  heldReason?: string;
  /** What the screening saw in it. */
  reasons?: string[];
  authentication?: Partial<FakeReceived["authentication"]>;
  /** Lower-case names. */
  headers?: Record<string, string>;
  attachments?: { name: string; contentType?: string; data: Uint8Array }[];
  virus?: boolean;
  at?: Date;
}

interface Refusal {
  status: number;
  name?: string;
  message?: string;
  headers?: Record<string, string>;
}

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
  key: string | null;
  auth: string | null;
}

type Answer = { status: number; body: unknown; headers?: Record<string, string> };

const answer = (status: number, body: unknown): Answer => ({ status, body });
const refusal = (status: number, name: string, message: string): Answer =>
  answer(status, { statusCode: status, name, message });
const missing = (what: string) => refusal(404, "not_found", `${what} not found.`);
const bareAddress = (value: string) => (/<([^<>]+)>\s*$/.exec(value)?.[1] ?? value).trim().toLowerCase();
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : value ? [String(value)] : []);

/** As MillionSend reads a From name: no address, link, phone number or header structure in it, 78 characters at most. */
const isFromName = (name: string) =>
  name.length <= 78 && !/[@:<>\r\n]/.test(name) && !/\w\.[a-z]{2,}/i.test(name) && !/\d[\d\s().-]{5,}\d/.test(name);

/**
 * An in-process MillionSend for tests (no network), with what an agent's inbox meets there: one inbox per address, on
 * the domain or one label under it, a reply held as a draft (202), one unsent reply draft per email (200 with the old
 * text, and a second held reply takes it over), idempotency keys whose hash covers the route and the body (409), and
 * held mail that a full access key reads. Domains are verified from `dns`, the public DNS as a test publishes it.
 * `mail` is the real adapter over it.
 */
export function createFakeMillionSend(options: { domain?: string; baseUrl?: string } = {}) {
  const domain = options.domain ?? "agents.example.com";
  const base = options.baseUrl ?? "https://mail.example.com";
  const apiKey = "test-key-not-real";
  const webhookSecret = "test-webhook-secret-not-real";

  const mxHost = "inbound.mail.example.com";
  const home: FakeDomain = {
    id: randomUUID(),
    name: domain,
    region: "us-east-1",
    key: "home",
    verified: true,
    failed: false,
    receiving: true,
    createdAt: new Date(),
  };
  const domains = new Map<string, FakeDomain>([[home.id, home]]);
  /** Domains other teams of MillionSend have. */
  const elsewhere = new Set<string>();
  const dns = {
    mx: new Map<string, { host: string; priority: number }[]>(),
    txt: new Map<string, string[]>(),
    /** Zones, each with its name servers. */
    ns: new Map<string, string[]>(),
    /** No lookup gets an answer. */
    down: false,
  };
  const looked = <T>(value: T) => (dns.down ? Promise.reject(new Error("queryMx ETIMEOUT")) : Promise.resolve(value));
  const resolver: DomainDns = {
    mx: (name) => looked(dns.mx.get(name) ?? []),
    txt: (name) => looked(dns.txt.get(name) ?? []),
    ns: (name) => looked(dns.ns.get(name) ?? []),
  };
  const inboxes = new Map<string, FakeInbox>();
  const received = new Map<string, FakeReceived>();
  const drafts = new Map<string, FakeDraft>();
  const sent: FakeSentEmail[] = [];
  const webhooks: { id: string; endpoint: string; status: "enabled" | "disabled" }[] = [];
  const calls: Call[] = [];
  /** Threads by inbox, so an email of another inbox's thread reads as missing. */
  const threads = new Map<string, string>();
  const keys = new Map<string, { hash: string; result: { sent: string } | { draft: string } }>();
  /** Idempotency keys whose first request is still running. */
  const running = new Set<string>();
  const planned: { match: string; answer: Refusal | "unreachable" | "lost"; times: number }[] = [];
  const state = {
    /** Why MillionSend's own rules hold a reply; empty: they let it go. */
    holdReplies: [] as string[],
    /** The key the server takes. */
    apiKey,
    /** The screening finds a held email unsafe again when somebody lets it through. */
    holdsAgain: false,
    /** The most it extracts of an email, said in `extracted.truncated`; null: a server that doesn't say. */
    extracts: null as number | null,
  };

  const wireInbox = (i: FakeInbox) => ({
    object: "inbox",
    id: i.id,
    name: i.address,
    email_address: i.address,
    from_name: i.fromName,
    kind: i.kind,
  });
  const wireDraft = (d: FakeDraft) => ({
    object: "inbox_draft",
    id: d.id,
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    subject: d.subject,
    html: null,
    text: d.text,
    thread_id: d.threadId,
    reply_to_email_id: d.answers,
    email_id: d.emailId,
    status: d.status,
    approval_reasons: d.reasons,
    attachments: d.attachments.map(({ filename }) => ({ filename })),
  });
  const wireSent = (e: FakeSentEmail) => ({
    id: e.id,
    direction: "outbound",
    from: e.from,
    to: e.to,
    cc: e.cc,
    bcc: e.bcc,
    subject: e.subject,
    text: e.text,
    status: e.lastEvent,
    email_id: e.id,
    thread_id: e.threadId,
    inbox_id: e.inboxId,
  });
  const wireScreening = (e: FakeReceived, i: FakeReceived["inboxes"][number] | undefined) => ({
    verdict: i?.verdict ?? "clean",
    sender_trust: i?.trust ?? "external",
    quarantine_reason: i?.verdict === "quarantined" || i?.verdict === "released" ? e.heldReason : null,
    reasons: e.reasons,
  });
  const wireListed = (e: FakeReceived) => ({
    id: e.id,
    from: bareAddress(e.from),
    to: e.to,
    cc: e.cc,
    bcc: [],
    reply_to: e.replyTo,
    received_for: e.inboxes.map((i) => inboxes.get(i.inbox_id)?.address ?? ""),
    created_at: e.at.toISOString(),
    subject: e.subject,
    inboxes: e.inboxes.map(({ trust: _, ...i }) => i),
    inbox_id: e.inboxes[0]?.inbox_id ?? null,
    thread_id: e.inboxes[0]?.thread_id ?? null,
    virus_verdict: e.virus ? "fail" : "pass",
    screening: { verdict: e.inboxes[0]?.verdict ?? "clean", sender_trust: e.inboxes[0]?.trust ?? "external" },
    attachments: e.attachments.map((a) => ({
      id: a.id,
      filename: a.name,
      content_type: a.contentType,
      size: a.data.byteLength,
    })),
  });
  /** A suspicious one is delivered, marked so. */
  const isDelivered = (verdict: AgentMailVerdict) => verdict !== "pending" && verdict !== "quarantined";

  function leave(inbox: FakeInbox, email: Omit<FakeSentEmail, "id" | "inboxId" | "from" | "lastEvent" | "at">) {
    const out: FakeSentEmail = {
      ...email,
      id: randomUUID(),
      inboxId: inbox.id,
      from: inbox.fromName ? `${inbox.fromName} <${inbox.address}>` : inbox.address,
      lastEvent: "sent",
      at: new Date(),
    };
    threads.set(out.threadId, inbox.id);
    sent.push(out);
    return out;
  }

  function newDraft(inbox: FakeInbox, fields: Partial<FakeDraft>): FakeDraft {
    const draft: FakeDraft = {
      id: randomUUID(),
      inboxId: inbox.id,
      threadId: null,
      answers: null,
      to: [],
      cc: [],
      bcc: [],
      subject: null,
      text: null,
      attachments: [],
      status: "draft",
      reasons: [],
      emailId: null,
      ...fields,
    };
    drafts.set(draft.id, draft);
    return draft;
  }

  /** A key's first outcome again, a conflict for another request under it, or the outcome of `run`, kept if it isn't a refusal. */
  function once(call: Call, run: () => { sent: FakeSentEmail } | { draft: FakeDraft } | Answer): Answer {
    const answerOf = (result: { sent: string } | { draft: string }): Answer => {
      if ("draft" in result) {
        const draft = drafts.get(result.draft);
        return draft ? answer(202, wireDraft(draft)) : missing("Draft");
      }
      const email = sent.find((e) => e.id === result.sent) as FakeSentEmail;
      const draft = /\/drafts\/([^/]+)\/send$/.exec(call.path)?.[1];
      return answer(
        200,
        draft ? { object: "inbox_draft", id: draft, thread_id: email.threadId, email_id: email.id } : wireSent(email),
      );
    };
    const hash = createHash("sha256")
      .update(`${call.path}\n${JSON.stringify(call.body ?? null)}`)
      .digest("hex");
    if (call.key !== null) {
      if (running.has(call.key)) {
        return refusal(
          409,
          "concurrent_idempotent_requests",
          "A request with this idempotency key is still processing",
        );
      }
      const before = keys.get(call.key);
      if (before && before.hash !== hash) {
        return refusal(409, "invalid_idempotent_request", "Idempotency key was used with a different payload");
      }
      if (before) return answerOf(before.result);
    }
    const outcome = run();
    if ("status" in outcome) return outcome;
    const result = "sent" in outcome ? { sent: outcome.sent.id } : { draft: outcome.draft.id };
    if (call.key !== null) keys.set(call.key, { hash, result });
    return answerOf(result);
  }

  /** The one unsent draft that answers this email in this inbox. */
  const unsentAnswer = (inbox: FakeInbox, emailId: string) =>
    [...drafts.values()].find(
      (d) => d.inboxId === inbox.id && d.answers === emailId && ["draft", "pending_approval"].includes(d.status),
    );

  function reply(call: Call, inbox: FakeInbox, threadId: string, emailId: string): Answer {
    return once(call, () => {
      const email = received.get(emailId);
      const here = email?.inboxes.find((i) => i.inbox_id === inbox.id && i.thread_id === threadId);
      if (!email || !here) return missing("Email");
      const fields = {
        threadId,
        to: email.replyTo.length > 0 ? email.replyTo : [bareAddress(email.from)],
        cc: strings(call.body?.cc),
        bcc: strings(call.body?.bcc),
        subject: String(call.body?.subject ?? `Re: ${email.subject}`),
        text: String(call.body?.text ?? ""),
      };
      if (state.holdReplies.length > 0) {
        const draft = unsentAnswer(inbox, emailId) ?? newDraft(inbox, { answers: emailId });
        return { draft: Object.assign(draft, fields, { status: "pending_approval", reasons: [...state.holdReplies] }) };
      }
      return { sent: leave(inbox, { ...fields, attachments: [], approved: false }) };
    });
  }

  function sendDraft(call: Call, inbox: FakeInbox, id: string): Answer {
    return once(call, () => {
      const draft = drafts.get(id);
      if (!draft || draft.inboxId !== inbox.id) return missing("Draft");
      if (draft.status === "sent") return refusal(409, "validation_error", "This draft was already sent");
      if (draft.status === "rejected") return refusal(409, "validation_error", "This draft was rejected");
      if (draft.status === "expired") return refusal(409, "validation_error", "This draft expired unapproved");
      if (draft.to.length + draft.cc.length + draft.bcc.length === 0) {
        return refusal(422, "validation_error", "A draft needs at least one recipient before it is sent");
      }
      const email = leave(inbox, {
        threadId: draft.threadId ?? randomUUID(),
        to: draft.to,
        cc: draft.cc,
        bcc: draft.bcc,
        subject: draft.subject ?? "",
        text: draft.text ?? "",
        attachments: draft.attachments,
        approved: true,
      });
      Object.assign(draft, { status: "sent", emailId: email.id, threadId: email.threadId, reasons: [] });
      return { sent: email };
    });
  }

  function createDraft(call: Call, inbox: FakeInbox): Answer {
    const body = call.body ?? {};
    const answers = body.reply_to_email_id ? String(body.reply_to_email_id) : null;
    const threadId = body.thread_id ? String(body.thread_id) : null;
    if (answers) {
      if (!received.get(answers)?.inboxes.some((i) => i.inbox_id === inbox.id && i.thread_id === threadId)) {
        return missing("Email");
      }
      const unsent = unsentAnswer(inbox, answers);
      if (unsent) return answer(200, wireDraft(unsent));
    }
    const draft = newDraft(inbox, { threadId, answers });
    fill(draft, body);
    return answer(201, wireDraft(draft));
  }

  function fill(draft: FakeDraft, body: Record<string, unknown>) {
    for (const field of ["to", "cc", "bcc"] as const) if (field in body) draft[field] = strings(body[field]);
    if ("subject" in body) draft.subject = body.subject === null ? null : String(body.subject);
    if ("text" in body) draft.text = body.text === null ? null : String(body.text);
    if ("attachments" in body) draft.attachments = (body.attachments as FakeFile[] | null) ?? [];
  }

  function underInbox(call: Call, inbox: FakeInbox, rest: string): Answer {
    const { method, body = {} } = call;
    if (rest === "") {
      if (method === "GET") return answer(200, wireInbox(inbox));
      if (method === "DELETE") {
        inboxes.delete(inbox.id);
        return answer(200, { object: "inbox", id: inbox.id, deleted: true });
      }
      if (typeof body.from_name === "string") {
        if (!isFromName(body.from_name)) return refusal(422, "validation_error", "from_name must be a plain name");
        inbox.fromName = body.from_name;
      }
      return answer(200, wireInbox(inbox));
    }
    const replied = /^\/threads\/([^/]+)\/emails\/([^/]+)\/reply$/.exec(rest);
    if (replied) return reply(call, inbox, replied[1] ?? "", replied[2] ?? "");
    const [, threadId, emailId = ""] = /^\/threads\/([^/]+)\/emails\/([^/]+)$/.exec(rest) ?? [];
    if (threadId) return threadEmail(call, inbox, threadId, emailId);
    const quarantined = /^\/quarantine\/([^/]+)\/release$/.exec(rest)?.[1];
    if (quarantined) return releaseOne(inbox, quarantined);
    if (rest === "/drafts") return createDraft(call, inbox);
    const [, id = "", action] = /^\/drafts\/([^/]+)(\/send)?$/.exec(rest) ?? [];
    if (action) return sendDraft(call, inbox, id);
    const draft = drafts.get(id);
    if (!draft || draft.inboxId !== inbox.id) return missing("Draft");
    if (method !== "GET" && draft.status === "sent") {
      return refusal(409, "validation_error", "This draft was already sent");
    }
    if (method === "DELETE") {
      drafts.delete(id);
      return answer(200, { object: "inbox_draft", id, deleted: true });
    }
    if (method === "PATCH") fill(draft, body);
    return answer(200, wireDraft(draft));
  }

  function releaseOne(inbox: FakeInbox, emailId: string): Answer {
    const here = received.get(emailId)?.inboxes.find((i) => i.inbox_id === inbox.id);
    if (here?.verdict !== "quarantined") return missing("No quarantined email with this id in the inbox");
    if (state.holdsAgain) {
      return refusal(409, "held_by_screening", "Screening found phishing, so the email stays in quarantine");
    }
    here.verdict = "released";
    return answer(200, { object: "inbox_release", inbox_id: inbox.id, email_id: emailId });
  }

  /** An inbox's own copy of an email: the only read that tells its trust and held reason when it isn't the oldest. */
  function threadEmail(call: Call, inbox: FakeInbox, threadId: string, emailId: string): Answer {
    const email = received.get(emailId);
    const here = email?.inboxes.find((i) => i.inbox_id === inbox.id && i.thread_id === threadId);
    if (!email || !here) return missing("Email");
    if (!isDelivered(here.verdict) && !call.path.includes("include_quarantined=true")) {
      return refusal(403, "email_quarantined", "This email is held in quarantine");
    }
    return answer(200, {
      id: email.id,
      direction: "inbound",
      from: email.from,
      text: email.text,
      screening: wireScreening(email, here),
    });
  }

  function listReceived(query: URLSearchParams): Answer {
    const since = Date.parse(query.get("since") ?? "") || 0;
    const held = query.get("quarantined") === "true";
    const all = [...received.values()]
      .filter((e) => e.at.getTime() > since && e.inboxes.some((i) => isDelivered(i.verdict)) !== held)
      .sort((a, b) => b.at.getTime() - a.at.getTime());
    const from = query.has("after") ? all.findIndex((e) => e.id === query.get("after")) + 1 : 0;
    const limit = Number(query.get("limit") ?? 20);
    const page = all.slice(from, from + limit);
    return answer(200, { object: "list", has_more: all.length > from + limit, data: page.map(wireListed) });
  }

  /** Only this text is without control characters. */
  function extracted(text: string) {
    const whole = text.replace(/[^\P{Cc}\n\t]/gu, "").trim();
    const kept = whole.slice(0, state.extracts ?? EXTRACTED_MAX);
    return { extracted_text: kept, ...(state.extracts ? { extracted: { truncated: kept !== whole } } : {}) };
  }

  function receivedOne(id: string): Answer {
    const email = received.get(id);
    if (!email) return missing("Email");
    return answer(200, {
      ...wireListed(email),
      object: "email",
      screening: wireScreening(email, email.inboxes[0]),
      html: email.html,
      text: email.text,
      ...extracted(email.text),
      headers: { from: email.from, subject: email.subject, ...email.headers },
      authentication: email.authentication,
    });
  }

  function attachment(emailId: string, id: string): Answer {
    const file = received.get(emailId)?.attachments.find((a) => a.id === id);
    if (!file) return missing("Attachment");
    return answer(200, {
      object: "attachment",
      id,
      filename: file.name,
      size: file.data.byteLength,
      content_type: file.contentType,
      download_url: `${base}/receiving/attachments/${emailId}/${id}?expires=1&signature=fake`,
    });
  }

  function wireDomain(d: FakeDomain) {
    const txt = (record: string, name: string, value: string) => {
      const live = dns.txt.get(name)?.includes(value) ? "found" : "missing";
      return { record, type: "TXT", name, value: `"${value}"`, ttl: "Auto", live, status: rowStatus(d, live) };
    };
    const mx = (record: string, name: string, value: string) => {
      const live = dns.mx.get(name)?.some((r) => r.host === value) ? "found" : "missing";
      return { record, type: "MX", name, value, priority: 10, ttl: "Auto", live, status: rowStatus(d, live) };
    };
    return {
      id: d.id,
      name: d.name,
      status: d.failed ? "failed" : d.verified ? "verified" : "pending",
      created_at: d.createdAt.toISOString(),
      region: d.region,
      capabilities: { sending: "enabled", receiving: d.receiving ? "enabled" : "disabled" },
      records: [
        txt("DKIM", `ms1._domainkey.${d.name}`, `v=DKIM1; k=rsa; p=${d.key}`),
        mx("SPF", `send.${d.name}`, "feedback.mail.example.com"),
        txt("SPF", `send.${d.name}`, "v=spf1 include:mail.example.com ~all"),
        txt("DMARC", `_dmarc.${d.name}`, "v=DMARC1; p=none;"),
        ...(d.receiving ? [mx("Receiving", d.name, mxHost)] : []),
      ],
    };
  }
  const rowStatus = (d: FakeDomain, live: string) =>
    live === "missing" ? "not_started" : d.verified ? "verified" : "pending";

  function underDomain({ method, body = {} }: Call, d: FakeDomain, verify: boolean): Answer {
    if (method === "DELETE") {
      domains.delete(d.id);
      for (const i of inboxes.values()) if (i.address.endsWith(`@${d.name}`)) inboxes.delete(i.id);
      return answer(200, { object: "domain", id: d.id, deleted: true });
    }
    if (verify) {
      const waiting = wireDomain(d).records.filter(
        (r) => (r.record === "DKIM" || r.record === "SPF") && r.live !== "found",
      );
      d.verified = waiting.length === 0 && !d.failed;
    }
    if (method === "PATCH" && (body.capabilities as { receiving?: string } | undefined)?.receiving === "enabled") {
      if (!d.verified) return refusal(422, "validation_error", "Receiving needs a verified domain");
      d.receiving = true;
    }
    return answer(200, { object: "domain", ...wireDomain(d) });
  }

  function addDomain(body: Record<string, unknown>): Answer {
    const name = String(body.name);
    if ([...domains.values()].some((d) => d.name === name)) return refusal(409, "conflict", "domain already added");
    if (elsewhere.has(name)) return refusal(409, "conflict", "domain already registered");
    const added: FakeDomain = {
      id: randomUUID(),
      name,
      region: String(body.region),
      key: randomUUID(),
      verified: false,
      failed: false,
      receiving: false,
      createdAt: new Date(),
    };
    domains.set(added.id, added);
    return answer(200, wireDomain(added));
  }

  function listDomains(query: URLSearchParams): Answer {
    const all = [...domains.values()];
    const from = query.has("after") ? all.findIndex((d) => d.id === query.get("after")) + 1 : 0;
    const limit = Number(query.get("limit") ?? 20);
    const data = all.slice(from, from + limit).map((d) => ({ ...wireDomain(d), records: undefined }));
    return answer(200, { object: "list", has_more: all.length > from + limit, data });
  }

  function createInbox(body: Record<string, unknown>): Answer {
    const address = String(body.email_address).toLowerCase();
    const fromName = body.from_name === undefined ? null : String(body.from_name);
    if (fromName !== null && !isFromName(fromName)) {
      return refusal(422, "validation_error", "from_name must be a plain name");
    }
    const host = address.slice(address.lastIndexOf("@") + 1);
    const own = [...domains.values()].some((d) => d.name === host && d.verified && d.receiving);
    if (!own && host.replace(/^[^.]+\./, "") !== domain) {
      return refusal(422, "validation_error", "email_address must be on a verified domain of this team");
    }
    if ([...inboxes.values()].some((i) => i.address === address)) {
      return refusal(409, "validation_error", "This address is already used by an inbox");
    }
    const inbox: FakeInbox = {
      id: randomUUID(),
      address,
      fromName,
      kind: String(body.kind ?? "agent"),
      safety: (body.safety as Record<string, unknown>) ?? {},
    };
    inboxes.set(inbox.id, inbox);
    return answer(201, wireInbox(inbox));
  }

  function route(call: Call, url: URL): Answer {
    if (call.auth !== `Bearer ${state.apiKey}`) return refusal(401, "invalid_api_key", "API key is invalid");
    const { method, body = {} } = call;
    const path = decodeURIComponent(url.pathname);
    if (path === "/inboxes" && method === "POST") return createInbox(body);
    if (path === "/domains") return method === "POST" ? addDomain(body) : listDomains(url.searchParams);
    const [, domainId, verify] = /^\/domains\/([^/]+)(\/verify)?$/.exec(path) ?? [];
    if (domainId) {
      const found = domains.get(domainId);
      return found ? underDomain(call, found, Boolean(verify)) : missing("Domain");
    }
    const inInbox = /^\/inboxes\/([^/]+)(.*)$/.exec(path);
    if (inInbox) {
      const ref = (inInbox[1] ?? "").toLowerCase();
      // Only a read takes the address in place of the id.
      const byAddress = method === "GET" && !inInbox[2];
      const inbox = inboxes.get(ref) ?? [...inboxes.values()].find((i) => byAddress && i.address === ref);
      return inbox ? underInbox(call, inbox, inInbox[2] ?? "") : missing("Inbox");
    }
    if (path === "/emails/receiving") return listReceived(url.searchParams);
    const file = /^\/emails\/receiving\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
    if (file) return attachment(file[1] ?? "", file[2] ?? "");
    const one = /^\/emails\/receiving\/([^/]+)$/.exec(path);
    if (one) return receivedOne(one[1] ?? "");
    if (path === "/webhooks") return answer(200, { object: "list", has_more: false, data: webhooks });
    const webhook = webhooks.find((w) => path === `/webhooks/${w.id}`);
    if (webhook) {
      Object.assign(webhook, body);
      return answer(200, { object: "webhook", id: webhook.id });
    }
    const email = sent.find((e) => path === `/emails/${e.id}`);
    if (!email) return missing("Email");
    const { id, lastEvent, at } = email;
    return answer(200, { object: "email", id, created_at: at.toISOString(), last_event: lastEvent });
  }

  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const call: Call = {
      method: init?.method ?? "GET",
      path: `${url.pathname}${url.search}`,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      key: headers.get("idempotency-key"),
      auth: headers.get("authorization"),
    };
    calls.push(call);
    const plan = planned.find((p) => `${call.method} ${call.path}`.includes(p.match));
    if (plan && --plan.times === 0) planned.splice(planned.indexOf(plan), 1);
    if (plan?.answer === "unreachable") throw new TypeError("fetch failed");
    if (plan && plan.answer !== "lost") {
      const { status, name = "refused", message = "Refused" } = plan.answer;
      return Response.json(
        { statusCode: status, name, message },
        { status, ...(plan.answer.headers ? { headers: plan.answer.headers } : {}) },
      );
    }
    const [, emailId, fileId] = /^\/receiving\/attachments\/([^/]+)\/([^/]+)$/.exec(url.pathname) ?? [];
    if (emailId) {
      const email = received.get(emailId);
      const data = email?.attachments.find((a) => a.id === fileId)?.data;
      if (email?.virus) return Response.json({ statusCode: 410, name: "email_blocked" }, { status: 410 });
      return data ? new Response(data.slice()) : new Response("{}", { status: 404 });
    }
    const { status, body } = route(call, url);
    if (plan) throw new DOMException("The operation timed out.", "TimeoutError");
    return Response.json(body, { status });
  }) as typeof fetch;

  const mail: AgentMail = createAgentMail({ apiKey, baseUrl: base, webhookSecret, domain, fetch: http });

  /** A webhook delivery, signed. */
  function webhook(type: string, data: Record<string, unknown>) {
    const body = JSON.stringify({ type, created_at: new Date().toISOString(), data });
    const id = `msg_${randomUUID()}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", webhookSecret).update(`${id}.${timestamp}.${body}`).digest("base64");
    const headers = new Headers({
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${signature}`,
    });
    return { headers, body };
  }

  return {
    mail,
    fetch: http,
    baseUrl: base,
    webhookSecret,
    state,
    inboxes,
    domains,
    elsewhere,
    dns,
    resolver,
    mxHost,
    received,
    drafts,
    sent,
    webhooks,
    calls,
    running,
    webhook,

    /**
     * What the next calls whose `METHOD /path` contains `match` get: a refusal, `unreachable` (it never arrived) or
     * `lost` (MillionSend did it and the answer never came).
     */
    next(match: string, what: Refusal | "unreachable" | "lost", times = 1) {
      planned.push({ match, answer: what, times });
    },

    /** Adds records to the public DNS, as a person does where their domain is managed. */
    publish(records: { type: "TXT" | "MX"; name: string; value: string; priority: number | null }[]) {
      for (const { type, name, value, priority } of records) {
        if (type === "TXT") dns.txt.set(name, [...(dns.txt.get(name) ?? []), value]);
        else dns.mx.set(name, [...(dns.mx.get(name) ?? []), { host: value, priority: priority ?? 10 }]);
      }
    },

    /** An email from outside; the webhooks MillionSend would send for it come back, one per inbox. */
    deliver(email: FakeDelivery) {
      const addresses = strings(email.to).map((a) => a.toLowerCase());
      const reached = [...inboxes.values()].filter((i) => addresses.includes(i.address));
      if (reached.length !== addresses.length) throw new Error(`no inbox for ${addresses.join(", ")}`);
      const row: FakeReceived = {
        id: randomUUID(),
        inboxes: reached.map((i) => ({
          inbox_id: i.id,
          thread_id: email.threadId && threads.get(email.threadId) === i.id ? email.threadId : randomUUID(),
          verdict: email.verdicts?.[i.address] ?? email.verdict ?? "clean",
          trust: email.trusts?.[i.address] ?? email.trust ?? "external",
        })),
        at: email.at ?? new Date(),
        from: email.from,
        to: email.toHeader ?? addresses,
        cc: email.cc ?? [],
        replyTo: email.replyTo ?? [],
        subject: email.subject ?? "Hello",
        text: email.text ?? "Hello there.",
        html: email.html ?? null,
        heldReason: email.heldReason ?? null,
        reasons: email.reasons ?? [],
        authentication: { spf: "pass", dkim: "pass", dmarc: "pass", ...email.authentication },
        headers: email.headers ?? {},
        attachments: (email.attachments ?? []).map((a) => ({
          id: randomUUID(),
          name: a.name,
          contentType: a.contentType ?? "application/octet-stream",
          data: a.data,
        })),
        virus: email.virus ?? false,
      };
      for (const i of row.inboxes) threads.set(i.thread_id, i.inbox_id);
      received.set(row.id, row);
      const webhooks = row.inboxes
        .filter((i) => i.verdict !== "pending")
        .map((i) =>
          webhook(isDelivered(i.verdict) ? "inbox.email.received" : "inbox.email.quarantined", {
            source: "system",
            inbox_id: i.inbox_id,
            thread_id: i.thread_id,
            email_id: row.id,
          }),
        );
      return { emailId: row.id, threadId: row.inboxes[0]?.thread_id ?? "", webhooks };
    },

    /** A person at MillionSend lets a held email through; its arrival time stays. */
    release(emailId: string) {
      const email = received.get(emailId);
      if (!email) throw new Error(`no email ${emailId}`);
      for (const i of email.inboxes) if (!isDelivered(i.verdict)) i.verdict = "released";
      return email.inboxes.map((i) =>
        webhook("inbox.email.received", { inbox_id: i.inbox_id, thread_id: i.thread_id, email_id: emailId }),
      );
    },
  };
}
