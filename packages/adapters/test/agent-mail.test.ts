import { describe, expect, test } from "bun:test";
import {
  AgentMailError,
  AgentMailSignatureError,
  createAgentMail,
  createFakeMillionSend,
  EXTRACTED_MAX,
  FileTooLargeError,
  MailAuthError,
} from "../src";

const ADA = "ada@acme.agents.example.com";
const NONE = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

/** A MillionSend where Ada has an inbox and got one email. */
async function setup() {
  const ms = createFakeMillionSend();
  const { inboxId } = await ms.mail.createInbox({ address: ADA, fromNames: ["Ada, AI agent at Acme"] });
  const { emailId, threadId } = ms.deliver({ to: ADA, from: "Bia <bia@example.com>", subject: "Invoice" });
  ms.calls.length = 0;
  const answer = { inboxId, threadId, emailId };
  return { ms, mail: ms.mail, inboxId, emailId, threadId, answer };
}

const failure = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof AgentMailError)) throw new Error(`expected an AgentMailError, got ${error}`);
  return error;
};

describe("inboxes", () => {
  test("one is made for agents, answering only and never forwarding, with no cap of MillionSend's own", async () => {
    const ms = createFakeMillionSend();
    const { inboxId } = await ms.mail.createInbox({ address: ADA, fromNames: ["Ada, AI agent at Acme"] });
    expect(ms.inboxes.get(inboxId)?.fromName).toBe("Ada, AI agent at Acme");
    expect(ms.calls).toEqual([
      {
        method: "POST",
        path: "/inboxes",
        key: null,
        auth: "Bearer test-key-not-real",
        body: {
          email_address: ADA,
          from_name: "Ada, AI agent at Acme",
          kind: "agent",
          safety: {
            accept_from: "anyone",
            screening: true,
            extract_codes: false,
            send_policy: "reply_only",
            private_codes: true,
            send_cap: null,
          },
        },
      },
    ]);
  });

  test("an address that has an inbox already keeps it; one that can't be read is tried later", async () => {
    const { ms, mail, inboxId } = await setup();
    expect(await mail.createInbox({ address: ADA, fromNames: ["Grace"] })).toEqual({ inboxId });
    expect(ms.inboxes.get(inboxId)?.fromName).toBe("Grace");
    ms.next("GET /inboxes/", { status: 404, name: "not_found" });
    const taken = await failure(mail.createInbox({ address: ADA, fromNames: ["Ada"] }));
    expect([taken.code, taken.retryable]).toEqual(["address_taken", true]);
  });

  test("an address is on the domain or one label under it, and nowhere else", async () => {
    const { mail } = createFakeMillionSend();
    for (const host of ["agents.example.com", "globex.agents.example.com"]) {
      await mail.createInbox({ address: `ada@${host}`, fromNames: ["Ada"] });
    }
    for (const host of ["a.b.agents.example.com", "example.com", "otheragents.example.com", "agents.example.com.net"]) {
      const refused = await failure(mail.createInbox({ address: `ada@${host}`, fromNames: ["Ada"] }));
      expect([refused.code, refused.retryable]).toEqual(["validation_error", false]);
    }
  });

  test("a From name MillionSend refuses gives way to the next one, on creating and on renaming", async () => {
    const ms = createFakeMillionSend();
    const names = ["Ada, AI agent at acme.example", "Ada, AI agent", "AI agent"];
    const { inboxId } = await ms.mail.createInbox({ address: ADA, fromNames: names });
    expect(ms.inboxes.get(inboxId)?.fromName).toBe("Ada, AI agent");
    await ms.mail.renameInbox(inboxId, ["Ada +55 11 5555 0100", "a@example.com", "AI agent"]);
    expect(ms.inboxes.get(inboxId)?.fromName).toBe("AI agent");
    const refused = await failure(ms.mail.renameInbox(inboxId, ["a@example.com"]));
    expect([refused.code, refused.retryable]).toEqual(["validation_error", false]);
  });

  test("a plan's limit or a narrower key is no use trying again", async () => {
    const { ms, mail } = await setup();
    for (const name of ["plan_limit_reached", "restricted_api_key"]) {
      ms.next("POST /inboxes", { status: 403, name });
      const error = await failure(mail.createInbox({ address: `x-${ADA}`, fromNames: ["X"] }));
      expect([error.code, error.retryable]).toEqual([name, false]);
    }
  });

  test("deleting goes by address, and one already gone is done", async () => {
    const { ms, mail, inboxId } = await setup();
    await mail.deleteInbox(ADA);
    expect(ms.inboxes.size).toBe(0);
    expect(ms.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /inboxes/${encodeURIComponent(ADA)}`,
      `DELETE /inboxes/${inboxId}`,
    ]);
    await mail.deleteInbox(ADA);
    await mail.createInbox({ address: ADA, fromNames: ["Ada"] });
    ms.next("DELETE /inboxes/", { status: 404, name: "not_found" });
    await mail.deleteInbox(ADA);
  });
});

describe("domains", () => {
  const NAME = "example.org";

  test("one goes where the server's own is, untracked, with the records its DNS needs", async () => {
    const ms = createFakeMillionSend();
    const added = await ms.mail.addDomain(NAME);
    expect(ms.calls.at(-1)?.body).toEqual({
      name: NAME,
      region: "us-east-1",
      open_tracking: false,
      click_tracking: false,
    });
    expect(added).toMatchObject({ verified: false, receiving: false });
    expect(added.records.map((r) => [r.purpose, r.type, r.name, r.priority, r.found])).toEqual([
      ["sign", "TXT", "ms1._domainkey.example.org", null, false],
      ["return", "MX", "send.example.org", 10, false],
      ["return", "TXT", "send.example.org", null, false],
      ["policy", "TXT", "_dmarc.example.org", null, false],
    ]);
    // Without the quotes a zone file puts around them.
    expect(added.records[0]?.value).toMatch(/^v=DKIM1; .*[^"]$/);
    expect(await ms.mail.findDomain(NAME)).toBe(added.id);
    expect(await ms.mail.receivingMx()).toEqual({ host: ms.mxHost, priority: 10 });
    // The server's own domain is asked about once.
    expect(ms.calls.filter((c) => /^\/domains\/[^/]+$/.test(c.path))).toHaveLength(1);
  });

  test("verified from DNS, then receiving; its inboxes go with it", async () => {
    const ms = createFakeMillionSend();
    const { id, records } = await ms.mail.addDomain(NAME);
    const inbox = () => ms.mail.createInbox({ address: `ada@${NAME}`, fromNames: ["Ada"] });
    await expect(ms.mail.receiveOn(id)).rejects.toMatchObject({ retryable: false, code: "validation_error" });
    await expect(inbox()).rejects.toMatchObject({ code: "validation_error" });
    ms.publish(records.filter((r) => r.purpose !== "policy"));
    expect(await ms.mail.verifyDomain(id)).toMatchObject({ verified: true, receiving: false });
    await ms.mail.receiveOn(id);
    const now = await ms.mail.verifyDomain(id);
    expect(now?.receiving).toBe(true);
    expect(now?.records.filter((r) => !r.found).map((r) => r.purpose)).toEqual(["policy", "receive"]);
    await inbox();
    // Its records gone, then given up.
    const txt = new Map(ms.dns.txt);
    ms.dns.txt.clear();
    expect(await ms.mail.verifyDomain(id)).toMatchObject({ verified: false, failed: false, receiving: true });
    for (const [name, value] of txt) ms.dns.txt.set(name, value);
    Object.assign(ms.domains.get(id) ?? {}, { failed: true });
    expect(await ms.mail.verifyDomain(id)).toMatchObject({ verified: false, failed: true });
    await ms.mail.removeDomain(id);
    expect([ms.inboxes.size, await ms.mail.findDomain(NAME)]).toEqual([0, null]);
    await ms.mail.removeDomain(id);
    expect(await ms.mail.verifyDomain(id)).toBeNull();
  });

  test("one that exists there, in this team or another, is said to exist and nothing else", async () => {
    const ms = createFakeMillionSend();
    await ms.mail.addDomain(NAME);
    ms.elsewhere.add("example.edu");
    for (const name of [NAME, "example.edu"])
      await expect(ms.mail.addDomain(name)).rejects.toMatchObject({ code: "domain_exists", retryable: false });
    expect(await ms.mail.findDomain("example.edu")).toBeNull();
  });

  test("found among more than a page of them", async () => {
    const ms = createFakeMillionSend();
    for (let n = 0; n < 120; n++) await ms.mail.addDomain(`d${n}.example.org`);
    expect(await ms.mail.findDomain("d119.example.org")).toBeTruthy();
    expect(ms.calls.filter((c) => c.path.startsWith("/domains?")).length).toBeGreaterThan(1);
  });

  test("a server's own domain that can't be read is asked about again", async () => {
    const ms = createFakeMillionSend();
    ms.next("GET /domains", "unreachable");
    await expect(ms.mail.receivingMx()).rejects.toMatchObject({ retryable: true });
    expect((await ms.mail.receivingMx()).host).toBe(ms.mxHost);
  });
});

describe("receiving", () => {
  test("an email as this inbox got it, its sender's name decoded", async () => {
    const { ms, mail, inboxId } = await setup();
    const at = new Date("2026-01-02T03:04:05.000Z");
    const { emailId, threadId } = ms.deliver({
      to: ADA,
      from: "=?UTF-8?B?QmlhIEFyYcO6am8=?= <Bia@Example.com>",
      subject: "Invoice",
      text: "Here it is.",
      cc: ["carl@example.com"],
      replyTo: ["billing@example.com"],
      headers: { "auto-submitted": "auto-replied" },
      attachments: [{ name: "a.pdf", contentType: "application/pdf", data: new Uint8Array(3) }],
      at,
    });
    const got = await mail.received(emailId, inboxId);
    expect(got).toEqual({
      emailId,
      threadId,
      copies: [],
      verdict: "clean",
      trust: "external",
      heldReason: null,
      reasons: [],
      authentication: { spf: "pass", dkim: "pass", dmarc: "pass" },
      from: { address: "bia@example.com", name: "Bia Araújo" },
      soleFrom: true,
      to: [ADA],
      cc: ["carl@example.com"],
      replyTo: ["billing@example.com"],
      subject: "Invoice",
      at: at.toISOString(),
      headers: expect.objectContaining({ "auto-submitted": "auto-replied" }),
      text: "Here it is.",
      attachments: [{ id: expect.any(String), name: "a.pdf", size: 3, contentType: "application/pdf" }],
    });
    expect(ms.calls.at(-1)?.path).toBe(`/emails/receiving/${emailId}?html_format=cid`);
  });

  test("a control character inside an encoded name doesn't come out", async () => {
    const { ms, mail, inboxId } = await setup();
    const { emailId } = ms.deliver({ to: ADA, from: "=?utf-8?B?QQBC?= <bia@example.com>" });
    expect((await mail.received(emailId, inboxId))?.from).toEqual({ address: "bia@example.com", name: "A B" });
  });

  test("two people in the From header are never one sender", async () => {
    const { ms, mail, inboxId } = await setup();
    for (const from of [
      "bia@example.com, carl@example.com",
      "bia@example.com\ncarl@example.com",
      "Team: bia@example.com, carl@example.com;",
      "",
    ]) {
      const { emailId } = ms.deliver({ to: ADA, from });
      expect((await mail.received(emailId, inboxId))?.soleFrom).toBe(false);
    }
  });

  test("nothing of an email that isn't clean comes out, though the server sends it", async () => {
    const { ms, mail, inboxId } = await setup();
    for (const verdict of ["pending", "quarantined", "suspicious"] as const) {
      const { emailId } = ms.deliver({
        to: ADA,
        from: "bia@example.com",
        text: "secret words",
        headers: { "x-note": "secret words" },
        attachments: [{ name: "secret words.pdf", data: new Uint8Array(1) }],
        verdict,
        heldReason: "injection",
      });
      const got = await mail.received(emailId, inboxId);
      const heldReason = verdict === "quarantined" ? "injection" : null;
      expect(got).toMatchObject({ verdict, heldReason, text: null, attachments: [], headers: {} });
      expect(JSON.stringify(got)).not.toContain("secret words");
      // Only for a person who asked to see it.
      const shown = await mail.received(emailId, inboxId, { held: true });
      expect(shown).toMatchObject({ verdict, text: "secret words", attachments: [{ name: "secret words.pdf" }] });
      if (verdict !== "quarantined") continue;
      ms.release(emailId);
      expect(await mail.received(emailId, inboxId)).toMatchObject({ verdict: "released", text: "secret words" });
    }
  });

  test("one in quarantine is let through there, unless the screening holds it again; any other needs nothing", async () => {
    const { ms, mail, inboxId } = await setup();
    const verdict = async (emailId: string) => (await mail.received(emailId, inboxId))?.verdict;
    const held = ms.deliver({ to: ADA, from: "bia@example.com", verdict: "quarantined", heldReason: "phishing" });
    ms.state.holdsAgain = true;
    expect(await mail.release(inboxId, held.emailId)).toBe("held");
    expect(await verdict(held.emailId)).toBe("quarantined");
    ms.state.holdsAgain = false;
    expect(await mail.release(inboxId, held.emailId)).toBe("released");
    expect(await mail.release(inboxId, held.emailId)).toBe("not_held");
    expect(await verdict(held.emailId)).toBe("released");
    const marked = ms.deliver({ to: ADA, from: "bia@example.com", verdict: "suspicious" });
    expect(await mail.release(inboxId, marked.emailId)).toBe("not_held");
    expect(await verdict(marked.emailId)).toBe("suspicious");
    ms.next("/release", { status: 403, name: "restricted_api_key" });
    expect((await failure(mail.release(inboxId, held.emailId))).code).toBe("restricted_api_key");
  });

  test("one longer than the service extracts is whole as plain text, and says it was cut when it came as HTML", async () => {
    const { ms, mail, inboxId } = await setup();
    const textOf = async (text: string, html?: string) => {
      const { emailId } = ms.deliver({ to: ADA, from: "bia@example.com", text, ...(html ? { html } : {}) });
      return (await mail.received(emailId, inboxId))?.text ?? "";
    };
    const text = `${"The list goes on. ".repeat(3000)}The last line.`;
    expect(await textOf(text)).toBe(text);
    const cut = await textOf(text, `<p>${text}</p>`);
    expect(cut).toStartWith(text.slice(0, EXTRACTED_MAX));
    expect(cut).not.toContain("The last line.");
    expect(cut).toEndWith("Its sender didn't cut it.]");
    expect(await textOf("Short.", "<p>Short.</p>")).toBe("Short.");
    // Cleaned as the service cleans what it extracts: a NUL would keep the email from being stored.
    const [NUL, ESC] = [String.fromCharCode(0), String.fromCharCode(27)];
    expect(await textOf(`\n\n${text}\r\nAnd${NUL} more${ESC}[2J.`)).toBe(`${text}\nAnd more[2J.`);
    expect(await textOf(`Dear${ESC} Ada, ${text}`)).toBe(`Dear Ada, ${text}`);
  });

  test("a service that says whether it cut an email is believed, however long the text", async () => {
    const { ms, mail, inboxId } = await setup();
    ms.state.extracts = 60_000;
    const textOf = async (text: string, html?: string) => {
      const { emailId } = ms.deliver({ to: ADA, from: "bia@example.com", text, ...(html ? { html } : {}) });
      return (await mail.received(emailId, inboxId))?.text ?? "";
    };
    const [whole, longer] = [3000, 6000].map((n) => `${"The list goes on. ".repeat(n)}The last line.`) as [
      string,
      string,
    ];
    expect(whole.length).toBeGreaterThan(EXTRACTED_MAX);
    expect(await textOf(whole, `<p>${whole}</p>`)).toBe(whole);
    expect(await textOf(longer, `<p>${longer}</p>`)).toEndWith("Its sender didn't cut it.]");
    expect(await textOf(longer)).toBe(longer);
  });

  test("the verdict is the one for the inbox asked about", async () => {
    const { ms, mail, inboxId } = await setup();
    const leo = "leo@acme.agents.example.com";
    const other = await mail.createInbox({ address: leo, fromNames: ["Leo"] });
    const { emailId } = ms.deliver({ to: [ADA, leo], from: "bia@example.com", verdicts: { [leo]: "quarantined" } });
    expect(await mail.received(emailId, inboxId)).toMatchObject({ verdict: "clean", text: "Hello there." });
    expect(await mail.received(emailId, other.inboxId)).toMatchObject({ verdict: "quarantined", text: null });
    // The copy that is held is not one to read this email at; with one verdict each names the other.
    expect((await mail.received(emailId, inboxId))?.copies).toEqual([]);
    const both = ms.deliver({ to: [ADA, leo], from: "bia@example.com" });
    const [ours, theirs] = await Promise.all(
      [inboxId, other.inboxId].map((inbox) => mail.received(both.emailId, inbox)),
    );
    expect(ours?.copies).toEqual([{ inboxId: other.inboxId, threadId: theirs?.threadId ?? "" }]);
    // Gone, and another inbox's.
    expect(await mail.received(NONE, inboxId)).toBeNull();
    expect(await mail.received(emailId, NONE)).toBeNull();
  });

  test("so are the sender's trust and the reason it is held, whichever inbox is older", async () => {
    const { ms, mail, inboxId } = await setup();
    const leo = "leo@acme.agents.example.com";
    const other = await mail.createInbox({ address: leo, fromNames: ["Leo"] });
    const both = { to: [ADA, leo], from: "bia@example.com", heldReason: "phishing", reasons: ["credential_lure"] };
    const { emailId } = ms.deliver({
      ...both,
      trusts: { [ADA]: "known_thread", [leo]: "unauthenticated" },
      verdicts: { [leo]: "quarantined" },
    });
    expect(await mail.received(emailId, inboxId)).toMatchObject({ trust: "known_thread", heldReason: null });
    expect(await mail.received(emailId, other.inboxId)).toMatchObject({
      verdict: "quarantined",
      trust: "unauthenticated",
      heldReason: "phishing",
      reasons: ["credential_lure"],
    });
    const reply = ms.deliver({ ...both, trusts: { [ADA]: "unauthenticated", [leo]: "known_thread" } });
    expect((await mail.received(reply.emailId, other.inboxId))?.trust).toBe("known_thread");
    // No answer about it: never the older inbox's trust.
    ms.next("/threads/", { status: 404, name: "not_found" });
    const first = ms.deliver({ ...both, trust: "known_thread" });
    expect((await mail.received(first.emailId, other.inboxId))?.trust).toBe("unauthenticated");
  });

  test("what arrived since a moment, held and not, page by page", async () => {
    const { ms, mail, inboxId } = await setup();
    const minute = (n: number) => new Date(Date.UTC(2020, 0, 1, 0, n));
    for (let n = 0; n < 130; n++) ms.deliver({ to: ADA, from: "bia@example.com", at: minute(n) });
    const held = ms.deliver({ to: ADA, from: "bia@example.com", at: minute(200), verdict: "quarantined" });
    ms.received.delete([...ms.received.keys()][0] ?? "");
    const first = await mail.receivedSince({ since: minute(9), held: false });
    expect(first.items).toHaveLength(100);
    expect(first.items[0]).toEqual({
      emailId: expect.any(String),
      inboxIds: [inboxId],
      at: minute(129).toISOString(),
    });
    const rest = await mail.receivedSince({ since: minute(9), held: false, after: first.next });
    expect([rest.items.length, rest.next]).toEqual([20, undefined]);
    const only = await mail.receivedSince({ since: minute(9), held: true });
    expect(only.items.map((i) => i.emailId)).toEqual([held.emailId]);
  });
});

describe("attachments", () => {
  async function withFile(data: Uint8Array, virus = false) {
    const { ms, mail, inboxId } = await setup();
    const { emailId } = ms.deliver({
      to: ADA,
      from: "bia@example.com",
      attachments: [{ name: "a.pdf", contentType: "application/pdf", data }],
      virus,
    });
    return { ms, mail, inboxId, emailId, id: ms.received.get(emailId)?.attachments[0]?.id ?? "" };
  }

  test("its bytes come by the signed link, without the key", async () => {
    const { ms, mail, inboxId, emailId, id } = await withFile(new Uint8Array([1, 2, 3]));
    expect(await mail.attachment(inboxId, emailId, id)).toEqual({
      filename: "a.pdf",
      contentType: "application/pdf",
      data: new Uint8Array([1, 2, 3]),
    });
    expect(ms.calls.at(-1)).toMatchObject({ path: expect.stringContaining("/receiving/attachments/"), auth: null });
  });

  test("one with a virus, one past 10 MB, one missing and an id that names another path are refused", async () => {
    const virus = await withFile(new Uint8Array(1), true);
    expect((await failure(virus.mail.attachment(virus.inboxId, virus.emailId, virus.id))).code).toBe("email_blocked");
    const big = await withFile(new Uint8Array(10 * 1024 * 1024 + 1));
    await expect(big.mail.attachment(big.inboxId, big.emailId, big.id)).rejects.toBeInstanceOf(FileTooLargeError);
    expect((await failure(big.mail.attachment(big.inboxId, big.emailId, NONE))).code).toBe("not_found");
    big.ms.calls.length = 0;
    expect((await failure(big.mail.attachment(big.inboxId, big.emailId, ".."))).code).toBe("not_found");
    expect((await failure(big.mail.attachment(big.inboxId, "..", big.id))).code).toBe("not_found");
    expect(big.ms.calls.map((c) => c.path)).toEqual([`/emails/receiving/${big.emailId}?html_format=cid`]);
  });

  test("a held email's file, and one of another inbox's email, never leave MillionSend", async () => {
    const { ms, mail, inboxId, emailId, id } = await withFile(new Uint8Array(1));
    const leo = "leo@acme.agents.example.com";
    const other = await mail.createInbox({ address: leo, fromNames: ["Leo"] });
    expect((await failure(mail.attachment(other.inboxId, emailId, id))).code).toBe("not_found");
    for (const verdict of ["pending", "quarantined", "suspicious"] as const) {
      const held = ms.deliver({
        to: [ADA, leo],
        from: "bia@example.com",
        verdicts: { [ADA]: verdict },
        attachments: [{ name: "a.pdf", data: new Uint8Array(1) }],
      });
      const file = ms.received.get(held.emailId)?.attachments[0]?.id ?? "";
      const refused = await failure(mail.attachment(inboxId, held.emailId, file));
      expect([refused.code, refused.retryable]).toEqual(["not_found", false]);
      // One its caller let out by itself is only marked there: what waits in quarantine is never given.
      const letOut = mail.attachment(inboxId, held.emailId, file, { suspicious: true });
      if (verdict === "suspicious") expect((await letOut).data).toHaveLength(1);
      else expect((await failure(letOut)).code).toBe("not_found");
      expect((await mail.attachment(other.inboxId, held.emailId, file)).data).toHaveLength(1);
    }
  });

  test("a signed link that can't be opened is in no error", async () => {
    const { ms, inboxId, emailId, id } = await withFile(new Uint8Array(1));
    const mail = createAgentMail({
      apiKey: "test-key-not-real",
      baseUrl: ms.baseUrl,
      webhookSecret: ms.webhookSecret,
      domain: "agents.example.com",
      fetch: (async (url: string, init?: RequestInit) => {
        if (!url.includes("signature=")) return ms.fetch(url, init);
        throw Object.assign(new Error(`UnexpectedRedirect fetching "${url}"`), { code: "UnexpectedRedirect" });
      }) as unknown as typeof fetch,
    });
    const error = await failure(mail.attachment(inboxId, emailId, id));
    expect([error.code, error.retryable]).toEqual(["unreachable", true]);
    expect(error.message).toContain("UnexpectedRedirect");
    expect(`${error.message} ${error.stack}`).not.toContain("signature=");
  });

  test("a link outside MillionSend's API is not followed", async () => {
    const { ms, inboxId, emailId, id } = await withFile(new Uint8Array(1));
    for (const link of ["https://files.example.net/x", "https://mail.example.com.example.net/x"]) {
      const asked: string[] = [];
      const mail = createAgentMail({
        apiKey: "test-key-not-real",
        baseUrl: "https://mail.example.com",
        webhookSecret: "test-webhook-secret-not-real",
        domain: "agents.example.com",
        fetch: (async (url: string, init?: RequestInit) => {
          if (url.includes("html_format")) return ms.fetch(url, init);
          asked.push(url);
          return Response.json({ id, download_url: link });
        }) as unknown as typeof fetch,
      });
      expect((await failure(mail.attachment(inboxId, emailId, id))).code).toBe("bad_link");
      expect(asked).toHaveLength(1);
    }
  });
});

describe("answering", () => {
  test("a reply goes to who wrote, with nobody added, once per key", async () => {
    const { ms, mail, answer, threadId } = await setup();
    const sent = await mail.reply({ ...answer, text: "Thank you.", key: "a:reply" });
    expect(sent).toEqual({ state: "sent", emailId: ms.sent[0]?.id ?? "", threadId });
    expect(ms.calls[0]).toMatchObject({ body: { text: "Thank you." }, key: "a:reply" });
    expect(ms.sent[0]).toMatchObject({ to: ["bia@example.com"], cc: [], bcc: [], approved: false });
    expect(await mail.reply({ ...answer, text: "Thank you.", key: "a:reply" })).toEqual(sent);
    expect(ms.sent).toHaveLength(1);
  });

  test("an email with a Reply-To is answered there, and not to its sender", async () => {
    const { ms, mail, inboxId } = await setup();
    const { emailId, threadId } = ms.deliver({ to: ADA, from: "bia@example.com", replyTo: ["billing@example.com"] });
    await mail.reply({ inboxId, threadId, emailId, text: "Hi", key: "k" });
    expect(ms.sent[0]?.to).toEqual(["billing@example.com"]);
  });

  test("a second held reply to an email takes the first one's draft", async () => {
    const { ms, mail, answer, inboxId } = await setup();
    ms.state.holdReplies = ["send_policy"];
    const one = await mail.reply({ ...answer, text: "One", key: "1" });
    const two = await mail.reply({ ...answer, text: "Two", key: "2" });
    if (one.state !== "held" || two.state !== "held") throw new Error("expected them held");
    expect(two.draftId).toBe(one.draftId);
    await mail.sendDraft({ inboxId, draftId: two.draftId, key: "2:draft" });
    expect(ms.sent.map((e) => e.text)).toEqual(["Two"]);
    // Sent, it is no longer the unsent one.
    const three = await mail.reply({ ...answer, text: "Three", key: "3" });
    if (three.state !== "held") throw new Error("expected it held");
    expect(three.draftId).not.toBe(one.draftId);
    // The key of a reply whose draft was deleted leads nowhere.
    await mail.deleteDraft(inboxId, three.draftId);
    const gone = await failure(mail.reply({ ...answer, text: "Three", key: "3" }));
    expect([gone.code, gone.retryable]).toEqual(["not_found", false]);
  });

  test("a held one is not called sent, and goes on only for how much an agent may write alone", async () => {
    const { ms, mail, answer, inboxId, threadId } = await setup();
    const hold = async (key: string, ...reasons: string[]) => {
      ms.state.holdReplies = reasons;
      const held = await mail.reply({ ...answer, text: "Hi", key });
      if (held.state !== "held") throw new Error("expected it held");
      expect(held.reasons).toEqual(reasons);
      return held;
    };
    expect((await hold("1", "send_policy")).releasable).toBe(true);
    expect((await hold("2", "ramp", "send_policy")).releasable).toBe(true);
    for (const reason of ["loop_guard:auto_submitted", "loop_burst", "reply_to_redirect", "private_code", "new_rule"]) {
      expect((await hold(reason, reason)).releasable).toBe(false);
      expect((await hold(`${reason}+`, "send_policy", reason)).releasable).toBe(false);
    }
    expect(ms.sent).toEqual([]);

    const { draftId } = await hold("4", "send_policy");
    // One key for both would be the first request's: MillionSend refuses the second.
    const same = await failure(mail.sendDraft({ inboxId, draftId, key: "4" }));
    expect([same.code, same.retryable]).toEqual(["invalid_idempotent_request", false]);
    const sent = await mail.sendDraft({ inboxId, draftId, key: "4:draft" });
    expect(sent).toEqual({ state: "sent", emailId: ms.sent[0]?.id ?? "", threadId });
    expect(ms.sent[0]).toMatchObject({ to: ["bia@example.com"], text: "Hi", approved: true });
    // Asked again under its key, the reply is the email its draft became.
    expect(await mail.reply({ ...answer, text: "Hi", key: "4" })).toEqual(sent);
    expect(ms.sent).toHaveLength(1);
  });
});

describe("drafts", () => {
  const content = { to: ["dan@example.com"], cc: ["eve@example.com"], bcc: [], subject: "Hi", text: "Hello" };

  test("a new conversation is made, then sent once", async () => {
    const { ms, mail, inboxId } = await setup();
    const { draftId } = await mail.createDraft({ inboxId, ...content });
    expect(ms.sent).toEqual([]);
    const sent = await mail.sendDraft({ inboxId, draftId, key: "k" });
    expect(ms.sent).toEqual([expect.objectContaining({ ...content, id: sent.emailId, threadId: sent.threadId })]);
    expect(await mail.sendDraft({ inboxId, draftId, key: "k" })).toEqual(sent);
    // Its key forgotten since: the draft says it went out.
    expect(await mail.sendDraft({ inboxId, draftId, key: "later" })).toEqual(sent);
    expect(ms.sent).toHaveLength(1);
  });

  test("its files go as base64, also on the unsent draft it takes over, whose own leave", async () => {
    const { ms, mail, answer, inboxId, threadId, emailId } = await setup();
    const file = (name: string) => ({
      filename: name,
      contentType: "text/plain",
      data: new TextEncoder().encode(name),
    });
    const wire = (name: string) => ({ filename: name, content_type: "text/plain", content: btoa(name) });
    const first = await mail.createDraft({ inboxId, ...content, attachments: [file("a.txt")] });
    await mail.sendDraft({ inboxId, draftId: first.draftId, key: "1" });
    ms.state.holdReplies = ["private_code"];
    await mail.reply({ ...answer, text: "Old words", key: "old" });
    const answers = { threadId, emailId };
    const next = await mail.createDraft({ inboxId, ...content, answers, attachments: [file("b.txt"), file("c.txt")] });
    await mail.sendDraft({ inboxId, draftId: next.draftId, key: "2" });
    expect(ms.sent.map((s) => s.attachments)).toEqual([[wire("a.txt")], [wire("b.txt"), wire("c.txt")]]);
  });

  test("the unsent draft that already answers an email gets this one's words and recipients", async () => {
    const { ms, mail, answer, inboxId, threadId, emailId } = await setup();
    ms.state.holdReplies = ["private_code"];
    const old = await mail.reply({ ...answer, text: "Old words", key: "old" });
    if (old.state !== "held") throw new Error("expected it held");
    const { draftId } = await mail.createDraft({ inboxId, ...content, answers: { threadId, emailId } });
    expect(draftId).toBe(old.draftId);
    expect(ms.calls.at(-1)).toMatchObject({ method: "PATCH", body: { ...content, attachments: null } });
    expect(await mail.sendDraft({ inboxId, draftId, key: "new" })).toMatchObject({ threadId });
    expect(ms.sent).toEqual([expect.objectContaining(content)]);
  });

  test("one sent while it was being changed is made again, not failed", async () => {
    const { ms, mail, inboxId, threadId, emailId } = await setup();
    const answers = { threadId, emailId };
    await mail.createDraft({ inboxId, ...content, answers });
    ms.next("PATCH /inboxes/", { status: 409, name: "validation_error" });
    const changed = await failure(mail.createDraft({ inboxId, ...content, answers }));
    expect([changed.code, changed.retryable]).toEqual(["draft_changed", true]);
  });

  test("one changed while it was being sent has not failed", async () => {
    const { ms, mail, inboxId } = await setup();
    const { draftId } = await mail.createDraft({ inboxId, ...content });
    for (const status of ["draft", "pending_approval"] as const) {
      Object.assign(ms.drafts.get(draftId) ?? {}, { status });
      ms.next("/send", { status: 409, name: "validation_error" });
      const changed = await failure(mail.sendDraft({ inboxId, draftId, key: "k" }));
      expect([changed.code, changed.retryable]).toEqual(["draft_changed", true]);
    }
    await mail.sendDraft({ inboxId, draftId, key: "k" });
    expect(ms.sent).toHaveLength(1);
  });

  test("one rejected or expired there, or held even so, has failed", async () => {
    const { ms, mail, inboxId } = await setup();
    for (const status of ["rejected", "expired"] as const) {
      const { draftId } = await mail.createDraft({ inboxId, ...content });
      Object.assign(ms.drafts.get(draftId) ?? {}, { status });
      const closed = await failure(mail.sendDraft({ inboxId, draftId, key: status }));
      expect([closed.code, closed.retryable]).toEqual(["draft_closed", false]);
    }
    const { draftId } = await mail.createDraft({ inboxId, ...content });
    ms.next("/send", { status: 202 });
    const held = await failure(mail.sendDraft({ inboxId, draftId, key: "h" }));
    expect([held.code, held.retryable]).toEqual(["held_by_provider", false]);
  });

  test("deleting one already gone is done, and one already sent is an error", async () => {
    const { mail, inboxId } = await setup();
    const { draftId } = await mail.createDraft({ inboxId, ...content });
    await mail.deleteDraft(inboxId, draftId);
    await mail.deleteDraft(inboxId, draftId);
    const sent = await mail.createDraft({ inboxId, ...content });
    await mail.sendDraft({ inboxId, draftId: sent.draftId, key: "k" });
    expect((await failure(mail.deleteDraft(inboxId, sent.draftId))).retryable).toBe(false);
  });
});

describe("refusals", () => {
  test("a wrong key is the key's fault, on every call", async () => {
    const { ms, mail, answer, inboxId } = await setup();
    ms.state.apiKey = "another-test-key";
    await expect(mail.reply({ ...answer, text: "Hi", key: "k" })).rejects.toBeInstanceOf(MailAuthError);
    await expect(mail.received(answer.emailId, inboxId)).rejects.toBeInstanceOf(MailAuthError);
    await expect(mail.createInbox({ address: ADA, fromNames: ["Ada"] })).rejects.toBeInstanceOf(MailAuthError);
  });

  test("what a send's refusal means: try again later, or never", async () => {
    const { ms, mail, answer } = await setup();
    const cases: [number, string, boolean, number?][] = [
      [403, "sending_paused", true],
      [403, "team_suspended", true],
      [403, "restricted_api_key", false],
      [403, "some_new_rule", false],
      [404, "not_found", false],
      [409, "concurrent_idempotent_requests", true, 5000],
      [409, "invalid_idempotent_request", false],
      [422, "all_recipients_suppressed", false],
      [422, "validation_error", false],
      [429, "rate_limit_exceeded", true],
      [500, "internal_server_error", true],
      [503, "unavailable", true],
    ];
    for (const [status, name, retryable, retryAfterMs] of cases) {
      ms.next("/reply", { status, name });
      const error = await failure(mail.reply({ ...answer, text: "Hi", key: name }));
      expect({ name: error.code, retryable: error.retryable, retryAfterMs: error.retryAfterMs }).toEqual({
        name,
        retryable,
        retryAfterMs,
      });
    }
    expect(ms.sent).toEqual([]);
    ms.next("/reply", { status: 429, name: "inbox_send_cap_reached", headers: { "retry-after": "90" } });
    expect((await failure(mail.reply({ ...answer, text: "Hi", key: "r" }))).retryAfterMs).toBe(90_000);
  });

  test("the same key while its first request runs is told to wait", async () => {
    const { ms, mail, answer } = await setup();
    ms.running.add("k");
    expect((await failure(mail.reply({ ...answer, text: "Hi", key: "k" }))).code).toBe(
      "concurrent_idempotent_requests",
    );
  });

  test("a send from an inbox that is gone says so, whichever call it was", async () => {
    const { ms, mail, answer, inboxId } = await setup();
    const content = { to: ["dan@example.com"], cc: [], bcc: [], subject: "Hi", text: "Hello" };
    const { draftId } = await mail.createDraft({ inboxId, ...content });
    ms.inboxes.clear();
    for (const send of [
      () => mail.reply({ ...answer, text: "Hi", key: "a" }),
      () => mail.createDraft({ inboxId, ...content }),
      () => mail.sendDraft({ inboxId, draftId, key: "b" }),
    ]) {
      const error = await failure(send());
      expect([error.code, error.retryable]).toEqual(["inbox_missing", true]);
    }
  });

  test("no answer is tried again, and an email MillionSend took meanwhile goes out once", async () => {
    const { ms, mail, answer } = await setup();
    const send = () => mail.reply({ ...answer, text: "Hi", key: "k" });
    ms.next("/reply", "unreachable");
    expect((await failure(send())).retryable).toBe(true);
    expect(ms.sent).toHaveLength(0);
    ms.next("/reply", "lost");
    expect((await failure(send())).code).toBe("unreachable");
    expect(ms.sent).toHaveLength(1);
    expect(await send()).toMatchObject({ state: "sent", emailId: ms.sent[0]?.id ?? "" });
    expect(ms.sent).toHaveLength(1);
  });

  test("the key is in no error", async () => {
    const { ms, mail, answer } = await setup();
    for (const what of ["unreachable", { status: 403, name: "restricted_api_key" }] as const) {
      ms.next("/reply", what);
      const error = await failure(mail.reply({ ...answer, text: "Hi", key: "k" }));
      expect(`${error.message} ${error.stack}`).not.toContain("test-key-not-real");
    }
  });
});

test("an email's status is the last thing that happened to it, and since when MillionSend has it", async () => {
  const { ms, mail, answer } = await setup();
  const sent = await mail.reply({ ...answer, text: "Hi", key: "k" });
  if (sent.state !== "sent") throw new Error("expected it sent");
  const takenAt = ms.sent[0]?.at.toISOString() ?? "";
  for (const last of ["sent", "queued", "bounced"]) {
    Object.assign(ms.sent[0] ?? {}, { lastEvent: last });
    expect(await mail.emailStatus(sent.emailId)).toEqual({ last, takenAt });
  }
  expect(await mail.emailStatus(NONE)).toBeNull();
});

describe("the webhook", () => {
  test("each event becomes ids and nothing else", async () => {
    const { ms, mail, inboxId, emailId } = await setup();
    const read = (type: string, data: Record<string, unknown>) => {
      const { headers, body } = ms.webhook(type, data);
      return mail.readWebhook(headers, body);
    };
    const data = { inbox_id: inboxId, email_id: emailId, subject: "words of a stranger" };
    expect(read("inbox.email.received", data)).toEqual({ kind: "received", inboxId, emailId });
    expect(read("inbox.email.quarantined", data)).toEqual({ kind: "held", inboxId, emailId });
    expect(read("email.delivered", data)).toEqual({ kind: "delivered", emailId });
    expect(read("email.complained", data)).toEqual({ kind: "complained", emailId });
    const bounced = (type: string) => read("email.bounced", { ...data, bounce: { type } });
    expect(bounced("Permanent")).toEqual({ kind: "bounced", emailId, permanent: true });
    expect(bounced("Transient")).toEqual({ kind: "bounced", emailId, permanent: false });
    for (const type of ["email.opened", "inbox.email.sent", "constructor", ""]) {
      expect(read(type, data)).toEqual({ kind: "other" });
    }
    expect(read("inbox.email.received", { ...data, email_id: "../webhooks" })).toEqual({ kind: "other" });
    expect(read("inbox.email.received", { email_id: emailId })).toEqual({ kind: "other" });
  });

  test("a delivery that isn't MillionSend's, or was changed or is old, is refused", async () => {
    const { ms, mail } = await setup();
    const { headers, body } = ms.webhook("email.delivered", { email_id: NONE });
    expect(() => mail.readWebhook(headers, `${body} `)).toThrow(AgentMailSignatureError);
    expect(() => mail.readWebhook(new Headers(), body)).toThrow(AgentMailSignatureError);
    const old = new Headers(headers);
    old.set("webhook-timestamp", String(Math.floor(Date.now() / 1000) - 3600));
    expect(() => mail.readWebhook(old, body)).toThrow(AgentMailSignatureError);
  });

  test("one MillionSend turned off comes back on, and a missing one is told", async () => {
    const { ms, mail } = await setup();
    const url = "https://chat.example.com/api/webhooks/agent-mail";
    ms.webhooks.push({ id: NONE, endpoint: "https://chat.example.com/other", status: "disabled" });
    expect(await mail.keepWebhookOn(url)).toBe("missing");
    const ours = { id: crypto.randomUUID(), endpoint: url, status: "disabled" as "enabled" | "disabled" };
    ms.webhooks.push(ours);
    expect(await mail.keepWebhookOn(url)).toBe("reenabled");
    expect(await mail.keepWebhookOn(url)).toBe("on");
    expect(ms.webhooks.map((w) => w.status)).toEqual(["disabled", "enabled"]);
  });
});
