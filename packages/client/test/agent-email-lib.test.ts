import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import { ApiError } from "../src/api/http";
import type {
  Agent,
  AgentEmailHealth,
  AgentEmailItem,
  AppNotification,
  EmailDomain,
  EmailDomainRecord,
} from "../src/api/types";
import { actionTextValues } from "../src/lib/actions";
import {
  emailAudienceLine,
  emailDomainLine,
  emailDomainStage,
  emailFolderOf,
  emailHealthNotice,
  emailLine,
  emailNames,
  emailWho,
  firstShown,
  heldLine,
  missingRecords,
  receivesNothing,
  recordsLeft,
  recordsText,
  sentLine,
  suggestedEmailDomain,
  unansweredLine,
  unansweredReason,
} from "../src/lib/agent-email";
import { errorText } from "../src/lib/errors";
import { formatShare, formatWeekdayTime } from "../src/lib/format";
import { headlineName, openTarget, workspaceHeadline } from "../src/lib/notifications";
import { sentLine as oneLine, savedFileName, visibleText } from "../src/lib/text";

const i18n = i18next.createInstance();
await i18n.init({ lng: "en", resources, interpolation: { escapeValue: false } });
const t = i18n.t as TFunction;
const who = { agent: "Ada", org: "Acme", writers: "anyone" as const };

describe("whom an agent answers by email", () => {
  const PEOPLE: Record<string, string> = { ana: "Ana Lima", rui: "Rui Prado", lin: "Lin Wei", jo: "Jo" };
  type At = Parameters<typeof emailAudienceLine>[2];
  const line = (more: Partial<Agent>, writers: At["writers"] = "anyone", notice: At["notice"] = "audience") =>
    emailAudienceLine(
      t,
      { name: "Ada", ownerUserId: "ana", ...more } as Agent,
      { writers, notice },
      (id) => PEOPLE[id],
      (id) => (id === "support" ? "Support" : undefined),
    );
  const some = (userIds: string[], roleIds: string[] = []) =>
    ({ audience: { mode: "people", userIds, roleIds } }) as Partial<Agent>;
  const only = { audience: { mode: "owner", userIds: [], roleIds: [] } } as Partial<Agent>;
  const OUTSIDE = " People outside get an answer only when Ada wrote to them first.";

  test("nothing for one that answers everyone; for the others who, and what somebody outside can expect", () => {
    expect(line({})).toBe("");
    expect(line(only)).toBe(`Ada only replies to Ana Lima.${OUTSIDE}`);
    expect(line(some(["rui"], ["support"]), "list")).toBe(
      `Ada only replies to Support, Ana Lima, and Rui Prado.${OUTSIDE}`,
    );
  });

  test("with only the team writing, nothing of anybody outside", () => {
    expect(line(only, "team")).toBe("Ada only replies to Ana Lima.");
  });

  test("a role that answers for it is named, and nobody only where there is nobody", () => {
    expect(line({ ...only, ownerUserId: null, ownerRoleId: "support" })).toBe(`Ada only replies to Support.${OUTSIDE}`);
    expect(line({ ...only, ownerUserId: null })).toBe("Ada isn't replying to anyone right now.");
    expect(line({ ...some([]), ownerUserId: null })).toBe("Ada isn't replying to anyone right now.");
    // The list alone, from a directory that doesn't say who is on it.
    expect(line({ audienceMode: "people", ownerUserId: null })).toBe(`Ada only replies to some people.${OUTSIDE}`);
    expect(line({ ...only, ownerUserId: "unknown" })).toBe(`Ada only replies to some people.${OUTSIDE}`);
  });

  test("where nobody outside is answered at all, or the server doesn't say, nothing is promised", () => {
    const at = (notice: unknown) =>
      emailAudienceLine(
        t,
        { name: "Ada", ownerUserId: "ana", ...only } as Agent,
        { writers: "anyone", notice } as At,
        (id) => PEOPLE[id],
        () => undefined,
      );
    for (const notice of ["plan", "workspace_paused", "something_new", undefined])
      expect(at(notice)).toBe("Ada only replies to Ana Lima.");
    // Read before it was narrowed.
    expect(at(null)).toBe(`Ada only replies to Ana Lima.${OUTSIDE}`);
  });

  test("a long list is no list of names", () => {
    expect(line(some(["rui", "lin", "jo"]))).toBe(`Ada only replies to some people.${OUTSIDE}`);
  });

  test("every language has a sentence of its own for it, and none reads the other half twice", () => {
    const words = Object.keys(resources).map((lng) =>
      i18n.getFixedT(lng)("agentEmail.notice.wroteFirst", { name: "Ada" }),
    );
    expect(new Set(words).size).toBe(words.length);
    for (const said of words) expect(said).toContain("Ada");
  });
});

describe("why an email is in Spam or got no answer", () => {
  test("every word the server and the mail service have for it reads as a reason of its own", () => {
    const held = ["phishing", "injection", "virus", "risky_attachment", "failed_auth", "not_allowlisted", "unscreened"];
    const spam = (reason: string | null) => heldLine(t, reason, "Ada");
    expect(new Set([...held, "something_new"].map(spam)).size).toBe(held.length + 1);
    expect(spam("screening_cap")).toBe(spam("unscreened"));
    const unanswered = [
      "automatic",
      "not_allowed",
      "unverified",
      "archived",
      "workspace_paused",
      "audience",
      "sending_paused",
      "undeliverable",
      "limit",
      "sender_left",
      "expired",
      "refused",
      "canceled",
      "not_sent",
      "not_needed",
    ];
    const said = unanswered.map((r) => unansweredReason(t, r, who));
    expect(said).not.toContain(null);
    expect(new Set(said).size).toBe(unanswered.length);
    expect(unansweredReason(t, "sender_left", who)).toBe("The sender left Acme");
    expect(unansweredReason(t, "not_needed", who)).toBe("No answer needed");
  });

  test("who may write decides the words of one that wasn't allowed", () => {
    expect(unansweredReason(t, "not_allowed", { ...who, writers: "team" })).toBe("Only your team can write to Ada");
    expect(unansweredReason(t, "not_allowed", { ...who, writers: "list" })).toBe("Not on Ada's list");
    // Anyone can write by now: no list to be off.
    expect(unansweredReason(t, "not_allowed", who)).toBe("Not allowed to write to Ada then");
    expect(unansweredReason(t, "workspace_paused", who)).toBe("Ada's work was paused");
    for (const reason of ["run_failed", "toString", null]) expect(unansweredReason(t, reason, who)).toBeNull();
  });

  const at = "2026-01-05T10:31:00.000Z";
  const line = (state: string, reason: string | null = null, minutes = 60) =>
    sentLine(t, { state, reason, at }, Date.parse(at) + minutes * 60_000);

  test("what became of a sent one is said only when it is something to know", () => {
    expect(line("delivered")).toBeNull();
    expect(line("bounced", "soft_bounce")).toContain("this time");
    expect(line("bounced")).toContain("doesn't accept");
    expect(line("complained")).toContain("spam");
  });

  test("one the mail service took and that hasn't arrived says so once five minutes have passed", () => {
    expect(line("sent", null, 4)).toBeNull();
    expect(line("sent", null, 6)).toBe("Still on its way.");
    expect(line("delivered", null, 6)).toBeNull();
    expect(line("bounced", null, 6)).toBe(line("bounced", null, 0));
    expect(line("sending", null, 6)).toBe("Sending");
    // Nobody asks what became of it any more.
    expect(line("sent", null, 3 * 24 * 60 - 1)).toBe("Still on its way.");
    expect(line("sent", null, 3 * 24 * 60)).toBeNull();
  });

  test("one that never left says what kept it, whatever the word for it brings after a colon", () => {
    const failed = (reason: string | null) => line("failed", reason);
    for (const reason of [
      "address_gone",
      "off",
      "archived",
      "workspace_paused",
      "sending_paused",
      "expired",
      "private_code",
      "loop_burst",
      "reply_to_redirect",
      "not_found",
      "suppressed",
      "all_recipients_suppressed",
      "canceled",
      "failed",
      "held_by_provider",
    ])
      expect({ reason, said: failed(reason) }).toEqual({ reason, said: expect.stringMatching(/^Not sent\. .+\.$/) });
    expect(failed("loop_guard:auto_reply")).toBe(failed("loop_guard"));
    expect(failed("bounced")).toContain("doesn't accept");
    for (const reason of ["something_new", "toString", "", null])
      expect(failed(reason)).toBe("This email wasn't sent.");
  });
});

test("one small line under an email says who let it out and what became of it, or why it got no answer", () => {
  const AT = "2026-01-05T10:31:00.000Z";
  const line = (
    state: string,
    sentBy: AgentEmailItem["sentBy"],
    { answers = true, reason = null as string | null, minutes = 0, direction = "out" as "in" | "out" } = {},
  ) =>
    emailLine(
      t,
      { direction, state, reason, sentBy, at: AT },
      { answers, readAt: Date.parse(AT) + minutes * 60_000, nameOf: (id) => (id === "u1" ? "Walter" : undefined) },
      who,
    );
  expect(line("sent", "itself")).toEqual({ sign: "reply", text: "Answered by itself" });
  expect(line("sent", "itself", { answers: false })?.text).toBe("Sent by itself");
  expect(line("sent", "itself", { minutes: 6 })).toEqual({
    sign: "clock",
    text: "Answered by itself · Still on its way.",
  });
  expect(line("delivered", { userId: "u1" }, { minutes: 6 })).toEqual({ sign: "approve", text: "Approved by Walter" });
  expect(line("sending", { userId: "u9" })?.text).toBe("Approved by someone who left · Sending");
  expect(line("bounced", null)).toEqual({ sign: "alert", text: "Bounced. The address doesn't accept email." });
  // One that never left was let out by nobody.
  expect(line("failed", "itself", { reason: "off" })?.text).toBe("Not sent. The agent's email was off by then.");
  expect(line("delivered", null)).toBeNull();
  expect(line("received", null, { direction: "in", reason: "limit" })).toEqual({
    sign: "info",
    text: "Not answered. Too many emails from outside that day.",
  });
  expect(line("held", null, { direction: "in", reason: "phishing" })).toBeNull();
});

test("the email whose answer never came says why, unless it carries a reason of its own", () => {
  const said = (reason: string | null, lastIn: string | null = null) =>
    unansweredLine(t, { state: "not_answered", reason }, { reason: lastIn }, who);
  expect(said("run_failed")).toBe("Something went wrong while Ada was answering.");
  expect(said("expired")).toBe("Not answered. Nobody approved the answer in time.");
  expect(said("something_new")).toBeNull();
  expect(said("expired", "limit")).toBeNull();
  expect(unansweredLine(t, { state: "waiting", reason: null }, undefined, who)).toBeNull();
});

test("a line names who wrote, never by a name that passes for an address", () => {
  expect(emailWho("Priya Nair", "priya@example.net")).toBe("Priya Nair");
  for (const name of [null, "", "\u2060", "ceo@acme.example.com", "ceo\uff20acme.example.com"])
    expect({ name, who: emailWho(name, "priya@example.net") }).toEqual({ name, who: "priya@example.net" });
  expect(emailWho(null, "ceo\u200b@example.net")).toBe("ceo\\u{200b}@example.net");
});

test("a name of ours is only for who has it", () => {
  const ours = emailNames([
    { name: "Acme" },
    { name: "Walter", email: "Walter@acme.example.com" },
    { name: "walter ", email: "w2@acme.example.com" },
  ]);
  expect(emailWho("Walter", "walter@acme.example.com", ours)).toBe("Walter");
  expect(emailWho("Walter", "w2@acme.example.com", ours)).toBe("Walter");
  for (const name of ["Walter", " WALTER", "Ｗalter", "acme"])
    expect(emailWho(name, "x@example.net", ours)).toBe("x@example.net");
  expect(emailWho("Walter Reed", "x@example.net", ours)).toBe("Walter Reed");
});

test("a conversation opens on its last emails, and as far back as what the person came for", () => {
  const item = (state: string, unread = false, direction: "in" | "out" = "in") => ({ state, unread, direction });
  const read = Array.from({ length: 6 }, () => item("received"));
  expect(firstShown(read, "inbox")).toBe(3);
  expect(firstShown(read.slice(0, 4), "inbox")).toBe(0);
  expect(
    firstShown(
      [read[0], read[0], item("held"), ...read].flatMap((i) => i ?? []),
      "spam",
    ),
  ).toBe(2);
  expect(firstShown([item("held", true), ...read, item("received", true), ...read], "inbox")).toBe(7);
  expect(firstShown([], "inbox")).toBe(0);
  expect(emailFolderOf([item("held"), item("sent", false, "out")])).toBe("spam");
  expect(emailFolderOf([item("held"), item("received")])).toBe("inbox");
  expect(emailFolderOf([item("sent", false, "out")])).toBe("sent");
});

test("why an email is in Spam is one sentence, and a reason this build doesn't know still says it", () => {
  expect(heldLine(t, "injection", "Ada")).toBe("This tries to give your agent orders, so Ada hasn't read it.");
  for (const reason of ["something_new", "toString", null])
    expect(heldLine(t, reason, "Ada")).toBe("This looks unsafe, so Ada hasn't read it.");
});

test("a value with nothing to see in it reads as empty, and an address hides no character", () => {
  for (const blank of ["", " ", "\u200b", "\u2060\u00ad", "\u3164 \u2800", "\u202e"])
    expect({ blank, line: oneLine(blank) }).toEqual({ blank, line: "" });
  // The joiner is part of this one picture, and of words in some scripts.
  for (const kept of ["Rui \u{1f468}\u200d\u{1f4bb}", "\u0646\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"])
    expect(oneLine(kept)).toBe(kept);
  expect(visibleText("ceo\u200b@acme.example.com")).toBe("ceo\\u{200b}@acme.example.com");
  expect(visibleText("ceo\u3164@acme.example.com")).toBe("ceo\\u{3164}@acme.example.com");
});

test("a conversation that is gone says so, and sends nobody to refresh the page", () => {
  const error = new ApiError(404, "agent_mail.thread_not_found", "Email conversation not found");
  expect(errorText(t, error)).toBe("This conversation is no longer here.");
});

test("the workspace's notice says the share as the reader writes it, and where sending pauses", () => {
  const health = (patch: Partial<AgentEmailHealth>) =>
    ({ status: "warning", metric: "bounce", rate: 0.043, limit: 0.04, resumesAt: null, ...patch }) as AgentEmailHealth;
  expect(emailHealthNotice(t, "en", undefined, "Acme")).toBeNull();
  expect(emailHealthNotice(t, "en", health({ status: "ok", metric: null }), "Acme")).toBeNull();
  const warning = emailHealthNotice(t, "en", health({}), "Acme");
  expect(warning).toMatchObject({ paused: false, title: "Many of Acme's emails are bouncing." });
  expect(warning?.text).toContain("4.3% bounced");
  // Where it pauses is a line the answer doesn't carry: its `limit` is the warning's own.
  expect(warning?.text.match(/[\d.]+%/g)).toEqual(["4.3%"]);
  const paused = emailHealthNotice(
    t,
    "en",
    health({ status: "paused", metric: "complaint", rate: 0.002, limit: 0.001 }),
    "Acme",
  );
  expect(paused).toMatchObject({ paused: true, title: "Agents can't send email for now." });
  expect(paused?.text).toContain("the limit is 0.1%");
  expect(formatShare("pt-BR", 0.0012)).toBe("0,12%");
  expect(formatWeekdayTime("en", "2026-12-25T21:00:00")).toBe("Friday 9:00 PM");
});

describe("the workspace's own domain", () => {
  const record = (patch: Partial<EmailDomainRecord>): EmailDomainRecord => ({
    type: "TXT",
    name: "agents.example.org",
    host: "agents",
    value: "v",
    priority: null,
    purpose: "return",
    optional: false,
    found: false,
    ...patch,
  });
  const domain = (patch: Partial<EmailDomain>) =>
    ({
      domain: "agents.example.org",
      zone: "example.org",
      state: "pending",
      records: null,
      inUse: false,
      moving: 0,
      wasReady: false,
      ...patch,
    }) as EmailDomain;

  test("one stage for each thing a person can do about it", () => {
    const records = [record({})];
    const stage = (patch: Partial<EmailDomain>) => emailDomainStage(domain(patch));
    expect(stage({})).toBe("making");
    expect(stage({ records })).toBe("records");
    expect(stage({ state: "ready", records })).toBe("ready");
    expect(stage({ state: "ready", records, inUse: true })).toBe("used");
    expect(stage({ state: "broken", records, inUse: true })).toBe("broken");
    expect(stage({ state: "broken", inUse: true })).toBe("lost");
    expect(stage({ state: "expired" })).toBe("expired");
    expect(stage({ state: "expired", wasReady: true })).toBe("letGo");
  });

  test("its line counts what is needed, and a mail server in front of it comes first", () => {
    const records = [record({ found: true }), record({ host: "b" }), record({ host: "c", optional: true })];
    expect(emailDomainLine(t, domain({ records }))).toBe("1 of 2 records found");
    expect(emailDomainLine(t, domain({ records: [...records, record({ conflict: "mx.other.example" })] }))).toBe(
      "Another mail server still gets its email",
    );
    const behind = [record({ found: true, conflict: "mx.other.example" })];
    expect(emailDomainLine(t, domain({ state: "broken", records: behind }))).toBe(
      "Another mail server still gets its email",
    );
    expect(missingRecords(records).map((r) => r.host)).toEqual(["b"]);
    expect(missingRecords([record({ found: true })])).toHaveLength(1);
  });

  test("no longer used, it says its agents are on their way back until the last one is", () => {
    const ready: Partial<EmailDomain> = { state: "ready", records: [record({ found: true })] };
    expect(emailDomainLine(t, domain({ ...ready, moving: 12 }))).toBe("Moving 12 agents");
    expect(emailDomainLine(t, domain(ready))).toBe("Ready, and no agent is on it");
  });

  test("a domain's email stops coming in when the record that brings it is gone, or comes after another server's", () => {
    const receive = (patch: Partial<EmailDomainRecord>) => record({ purpose: "receive", found: true, ...patch });
    expect(receivesNothing([receive({}), record({})])).toBe(false);
    expect(receivesNothing([receive({ found: false })])).toBe(true);
    expect(receivesNothing([receive({ conflict: "mx.other.example" })])).toBe(true);
  });

  test("another server's record is only to remove, and ours beside it is to add until it is there", () => {
    const beaten = record({ host: "in", conflict: "mx.other.example.net" });
    const left = recordsLeft([record({ host: "a", found: true }), record({ host: "o", optional: true }), beaten]);
    expect(left.remove).toEqual([beaten]);
    expect(left.add.map((r) => [r.host, r.conflict])).toEqual([
      ["in", undefined],
      ["o", undefined],
    ]);
    expect(left.found.map((r) => r.host)).toEqual(["a"]);
    expect(recordsLeft([{ ...beaten, found: true }]).add).toEqual([]);
  });

  test("every record copies as one text, its priority in a column of its own", () => {
    expect(recordsText(t, [record({ type: "MX", priority: 10, value: "in.example.net" })])).toBe(
      "Type\tName\tValue\tPriority\nMX\tagents\tin.example.net\t10",
    );
  });

  test("only a refusal for a domain with email offers another name", () => {
    const error = (code: string) => new ApiError(409, code, code, { suggestion: "agents.example.org" });
    expect(suggestedEmailDomain(error("agent_mail.domain_has_email"))).toBe("agents.example.org");
    expect(suggestedEmailDomain(error("agent_mail.domain_taken"))).toBeNull();
    expect(suggestedEmailDomain(new Error("offline"))).toBeNull();
  });
});

test("a change to an agent's email is a sentence with nothing left to fill in, who may write named or not", () => {
  const said = (action: string, words: Record<string, string>) => {
    const values = actionTextValues(
      { kind: "workspace.changed", target: {}, params: { action, ...words } } as never,
      t,
    );
    return t("agentActions.workspace.changed", { ...values, defaultValue: "" } as never) as unknown as string;
  };
  for (const variant of ["on", "off", "anyone", "team"])
    expect(said("set_agent_email", { agent: "Ada", variant })).toMatch(/^[^{]*<b>Ada<\/b>[^{]*$/);
  expect(said("set_agent_email", { agent: "Ada", variant: "list", list: "jo@example.net" })).toContain(
    "jo@example.net",
  );
  expect(said("set_agent_email", { agent: "Ada", variant: "list" })).toBe(
    "Let only who is on its list write to <b>Ada</b> by email",
  );
});

test("sending on hold is a notice with its own words by cause, and it opens the workspace's email settings", () => {
  const n = (reason?: string) =>
    ({
      id: "n",
      kind: "mail_paused",
      waiting: false,
      actors: [],
      count: 1,
      source: {},
      latest: { reason },
    }) as unknown as AppNotification;
  expect(t(workspaceHeadline(n("complaint")) as string)).toContain("marked their emails as spam");
  for (const reason of ["bounce", undefined]) expect(t(workspaceHeadline(n(reason)) as string)).toContain("came back");
  expect(openTarget(n("bounce"))).toMatchObject({ params: { section: "email" } });
});

test("the workspace's own domain broken, or let go, is a notice that names it and opens its settings", () => {
  const said = (reason: string) => {
    const n = {
      id: "n",
      kind: "mail_domain",
      waiting: false,
      actors: [],
      count: 1,
      source: {},
      latest: { reason, title: "agents.example.org" },
    } as unknown as AppNotification;
    expect(openTarget(n)).toMatchObject({ params: { section: "email" } });
    return t(workspaceHeadline(n) as string, { name: headlineName(n) });
  };
  expect(said("broken")).toBe("agents.example.org stopped working, so your agents' email waits");
  expect(said("given_up")).toBe("The records of agents.example.org were gone for 30 days, so your agents left it");
});

test("email an agent left without an answer opens the one conversation, or its Email with several", () => {
  const n = (source: object) =>
    ({ kind: "mail_unanswered", actors: [], source, latest: {} }) as unknown as AppNotification;
  const page = { to: "/org/$orgId/agents/$agentId", params: { agentId: "a1" } } as const;
  expect(openTarget(n({ agentId: "a1", mailThreadId: "t1" }))).toEqual({
    ...page,
    search: { tab: "email", mail: "t1" },
  });
  expect(openTarget(n({ agentId: "a1" }))).toEqual({ ...page, search: { tab: "email" } });
});

test("an email its plan refused says so, and a reason from a newer server says nothing", () => {
  const owner = { agent: "Ada", org: "Acme", writers: "anyone" } as const;
  expect(unansweredReason(t, "plan", owner)).toBe("Ada's AI plan only answers some people");
  expect(unansweredReason(t, "from_a_newer_server", owner)).toBeNull();
});

test("a file is saved under what can be seen of its name, its joiners kept where writing needs them", () => {
  expect(savedFileName("invoice\u202efdp.exe")).toBe("invoicefdp.exe");
  expect(savedFileName("a\u200bb\u200d.pdf")).toBe("ab.pdf");
  expect(savedFileName("\u200fדוח.pdf")).toBe("דוח.pdf");
  expect(savedFileName("می\u200cخواهم 👩\u200d💻.pdf")).toBe("می\u200cخواهم 👩\u200d💻.pdf");
  expect(savedFileName("two\nlines.txt")).toBe("two lines.txt");
  expect(savedFileName("\u200b \u202e")).toBe("");
});
