import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import { ApiError } from "../src/api/http";
import type { AgentEmailHealth, AppNotification, EmailDomain, EmailDomainRecord } from "../src/api/types";
import { actionTextValues } from "../src/lib/actions";
import {
  emailDomainLine,
  emailDomainStage,
  emailHealthNotice,
  heldReason,
  missingRecords,
  onlyConflict,
  receivesNothing,
  recordsInOrder,
  recordsText,
  sentLine,
  suggestedEmailDomain,
  unansweredReason,
} from "../src/lib/agent-email";
import { errorText } from "../src/lib/errors";
import { formatShare, formatWeekdayTime } from "../src/lib/format";
import { headlineName, openTarget, workspaceHeadline } from "../src/lib/notifications";
import { sentLine as oneLine, visibleText } from "../src/lib/text";

const i18n = i18next.createInstance();
await i18n.init({ lng: "en", resources, interpolation: { escapeValue: false } });
const t = i18n.t as TFunction;
const who = { agent: "Ada", org: "Acme", writers: "anyone" as const };

describe("why an email was held back or got no answer", () => {
  test("a reason this build doesn't know never shows raw, and never says the email was safe", () => {
    expect(heldReason(t, "phishing")).toBe("Looks like phishing");
    for (const reason of ["suspicious", "something_new", "constructor", "", null])
      expect(heldReason(t, reason)).toBe("Looks unsafe");
  });

  test("every word the server and the mail service have for it reads as a reason of its own", () => {
    const held = ["phishing", "injection", "virus", "risky_attachment", "failed_auth", "not_allowlisted", "unscreened"];
    expect(new Set([...held.map((r) => heldReason(t, r)), "Looks unsafe"]).size).toBe(held.length + 1);
    expect(heldReason(t, "screening_cap")).toBe(heldReason(t, "unscreened"));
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

  test("what a person still has to do comes before what is done, another server's record first", () => {
    const found = record({ host: "found", found: true });
    const optional = record({ host: "optional", optional: true });
    const missing = record({ host: "missing" });
    const conflict = record({ host: "conflict", conflict: "mx.other.example" });
    expect(recordsInOrder([found, optional, missing, conflict]).map((r) => r.host)).toEqual([
      "conflict",
      "missing",
      "optional",
      "found",
    ]);
    expect(onlyConflict([found, optional, conflict])).toBe(true);
    expect(onlyConflict([missing, conflict])).toBe(false);
    expect(onlyConflict([found])).toBe(false);
  });

  test("a domain's email stops coming in when the record that brings it is gone, or comes after another server's", () => {
    const receive = (patch: Partial<EmailDomainRecord>) => record({ purpose: "receive", found: true, ...patch });
    expect(receivesNothing([receive({}), record({})])).toBe(false);
    expect(receivesNothing([receive({ found: false })])).toBe(true);
    expect(receivesNothing([receive({ conflict: "mx.other.example" })])).toBe(true);
  });

  test("every record copies as one text, a priority before its value", () => {
    expect(recordsText(t, [record({ type: "MX", priority: 10, value: "in.example.net" })])).toBe(
      "Type\tName\tValue\nMX\tagents\t10 in.example.net",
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
