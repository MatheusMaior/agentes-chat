import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createFakeMillionSend } from "@agenteschat/adapters";
import { and, countQueries, eq, gt, inArray, isNotNull, isNull, lt, not, schema } from "@agenteschat/db";
import { issuedBy } from "@agenteschat/db/testing";
import {
  AGENT_MAIL_PROVISION_JOB,
  AGENT_MAIL_RELEASE_JOB,
  addOwnDomain,
  addressForNewAgent,
  agentEmails,
  checkDomain,
  checkNewDomain,
  checkOwnDomain,
  createAgent,
  createAgentMailSweep,
  createOrganization,
  currentAddress,
  deleteAgent,
  drainOutbox,
  getOwnDomain,
  getWorkspaceEmail,
  giveAddress,
  isGoneThread,
  listMemberships,
  moveAgents,
  type OwnDomain,
  ownDomainAllowed,
  purgeWorkspace,
  queueDomainChecks,
  releaseLate,
  removeOwnDomain,
  requestReset,
  resetWorkspace,
  scheduleDeletion,
  sendingWaits,
  setAddressEnabled,
  setAddressWriters,
  setAgentMailServer,
  setOwnDomainInUse,
  updateAgentEmail,
  updateWorkspaceEmail,
} from "../src";
import { addUser, type Fixture, setup } from "./fixtures";

/** A workspace's own domain for its agents' email (ADR 0333): DNS says whose it is, and no agent loses an address. */

const { agentAddresses, agentMailDomains, agentMailItems, agentMailThreads, agents, outbox } = schema;
const MODEL = { model: "claude-sonnet-5-5" };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const later = (ms: number) => new Date(Date.now() + ms);

let f: Fixture;
let ms: ReturnType<typeof createFakeMillionSend>;
type Workspace = { org: string; owner: string };
let acme: Workspace;
let globex: Workspace;
let looks: number;

const own = (orgs: string[] | null = null) => ({ orgs, appHost: "chat.example.net", dns: ms.resolver });
beforeEach(async () => {
  looks = 0;
  ms = createFakeMillionSend();
  f = await setup();
  setAgentMailServer(ms.mail, null, own());
  acme = { org: f.org.id, owner: f.owner.id };
  const bia = await addUser(f.db, "bia");
  const { organization } = await createOrganization(f.db, bia.id, { name: "Globex" });
  globex = { org: organization.id, owner: bia.id };
});
afterEach(async () => {
  setAgentMailServer(null);
  await f.close();
});

const NAME = "example.org";
const add = (who: Workspace, name = NAME) => addOwnDomain(f.db, who.owner, who.org, name);
const rowOf = async (who: Workspace) =>
  (await f.db.select().from(agentMailDomains).where(eq(agentMailDomains.orgId, who.org)))[0];
const stateOf = async (who: Workspace) => (await rowOf(who))?.state ?? null;
/** One look, `at` a later time so the limit on looks never answers instead. */
const look = async (who: Workspace, at = later(++looks * 11_000)) => {
  await checkDomain(f.db, (await rowOf(who))?.id ?? "", at);
  return stateOf(who);
};
const publish = (domain: OwnDomain, ...without: string[]) =>
  ms.publish((domain.records ?? []).filter((r) => !without.includes(r.purpose)));
/** A domain the operator adds to the team at the provider. */
const byHand = (name: string) =>
  ms.fetch(`${ms.baseUrl}/domains`, {
    method: "POST",
    headers: { authorization: `Bearer ${ms.state.apiKey}` },
    body: JSON.stringify({ name, region: "us-east-1" }),
  });
const drain = (now?: Date) => drainOutbox(f.db, f.handlers, { now });
const inboxes = () => [...ms.inboxes.values()].map((i) => i.address).sort();
const names = () => [...ms.domains.values()].map((d) => d.name).sort();
const make = (name: string, who = acme) =>
  createAgent(f.db, who.owner, who.org, { name, handle: name.toLowerCase() }, MODEL);
const address = async (agentId: string) => (await currentAddress(f.db, agentId))?.address ?? null;
const addressesOf = (agentId: string) => f.db.select().from(agentAddresses).where(eq(agentAddresses.agentId, agentId));
const refusal = async (work: Promise<unknown>) => {
  const error = (await work.then(
    () => null,
    (e: unknown) => e,
  )) as { code?: string; message: string; params?: Record<string, unknown> } | null;
  if (!error) throw new Error("not refused");
  return error;
};

/** A domain that is the workspace's, with its agents on it when `inUse`. */
async function readyDomain(who = acme, { inUse = false } = {}) {
  publish(await add(who));
  await look(who);
  expect(await stateOf(who)).toBe("ready");
  if (inUse) {
    await setOwnDomainInUse(f.db, who.owner, who.org, true);
    await drain();
  }
}

describe("whose a domain is", () => {
  test("asked for by one workspace: every record at once, and ready only when all of them are there", async () => {
    ms.dns.ns.set(NAME, ["ns1.host.example"]);
    const domain = await add(acme, " https://Team.Example.org./settings ");
    expect(domain).toMatchObject({ domain: "team.example.org", state: "pending", inUse: false, moving: 0, zone: NAME });
    expect(domain.nameServers).toEqual(["ns1.host.example"]);
    expect(domain.records?.map((r) => [r.type, r.host, r.purpose, r.priority, r.optional, r.found])).toEqual([
      ["TXT", "ms1._domainkey.team", "sign", null, false, false],
      ["MX", "send.team", "return", 10, false, false],
      ["TXT", "send.team", "return", null, false, false],
      ["TXT", "_dmarc.team", "policy", null, true, false],
      ["MX", "team", "receive", 10, false, false],
    ]);
    expect(domain.records?.some((r) => r.value.includes('"'))).toBe(false);
    expect(domain.records?.at(-1)?.value).toBe(ms.mxHost);
    // The domain itself is "@" where it is the zone.
    expect((await add(globex)).records?.at(-1)?.host).toBe("@");

    // The recommended one is never waited for.
    publish(domain, "policy", "receive");
    expect(await look(acme)).toBe("pending");
    ms.dns.mx.set("team.example.org", [{ host: ms.mxHost, priority: 10 }]);
    expect(await look(acme)).toBe("ready");
    const now = await getOwnDomain(f.db, acme.owner, acme.org);
    expect(now?.records?.filter((r) => !r.found).map((r) => r.purpose)).toEqual(["policy"]);
    expect(now?.expiresAt).toBeNull();
  });

  test("two ask for one: only the one whose proof is in DNS gets it, though the other asked first", async () => {
    const first = await add(acme);
    expect(first.records?.some((r) => r.purpose === "proof")).toBe(false);
    const second = await add(globex);
    // They share the one domain at the provider, and each has a proof of its own from now on.
    expect(names()).toEqual(["agents.example.com", NAME]);
    const proofs = await Promise.all(
      [acme, globex].map(
        async (who) =>
          (await getOwnDomain(f.db, who.owner, who.org))?.records?.find((r) => r.purpose === "proof")?.value,
      ),
    );
    expect(proofs[0]).toMatch(/^agentes-verify=[0-9a-f]{40}$/);
    expect(new Set(proofs).size).toBe(2);

    publish(second, "proof");
    expect([await look(acme), await look(globex)]).toEqual(["pending", "pending"]);
    // One that only starts or ends like it is not it.
    ms.dns.txt.set("_agentes.example.org", [`${proofs[0]}0`, `x${proofs[1]}`]);
    expect([await look(acme), await look(globex)]).toEqual(["pending", "pending"]);
    ms.dns.txt.set("_agentes.example.org", ["something else", proofs[1] ?? ""]);
    expect(await look(acme)).toBe("pending");
    expect(await look(globex)).toBe("ready");
    expect(await stateOf(acme)).toBe("expired");
    expect((await refusal(add(acme))).code).toBe("agent_mail.domain_taken");
  });

  test("whoever asked, removed it and came back has to prove it too, and so does the one that stayed", async () => {
    const alone = await add(acme);
    await add(globex);
    await removeOwnDomain(f.db, acme.owner, acme.org);
    await drain();
    await add(acme);
    publish(alone);
    expect([await look(acme), await look(globex)]).toEqual(["pending", "pending"]);
    publish({ records: (await getOwnDomain(f.db, globex.owner, globex.org))?.records ?? null } as OwnDomain);
    expect([await look(acme), await look(globex)]).toEqual(["pending", "ready"]);
  });

  test("records left in DNS by one that gave up let nobody else in", async () => {
    await readyDomain(acme);
    await removeOwnDomain(f.db, acme.owner, acme.org);
    await drain();
    const next = await add(globex);
    publish(next, "proof");
    expect(await look(globex)).toBe("pending");
    expect((await rowOf(globex))?.needsProof).toBe(true);
  });

  test("a check while the first request is still being made asks nothing: the domain it makes stays its workspace's", async () => {
    let checked = false;
    const addDomain: typeof ms.mail.addDomain = async (name) => {
      if (!checked) {
        checked = true;
        await checkOwnDomain(f.db, acme.owner, acme.org);
      }
      return ms.mail.addDomain(name);
    };
    setAgentMailServer({ ...ms.mail, addDomain }, null, own());
    expect((await add(acme)).records).toHaveLength(5);
    expect(checked).toBe(true);
    expect(ms.calls.filter((c) => c.method === "POST" && c.path === "/domains")).toHaveLength(1);
    await drain();
    expect(names()).toContain(NAME);
  });

  test("one broken for 30 days is let go, and whoever has it now can prove it", async () => {
    await readyDomain(acme, { inUse: true });
    const ada = await make("Ada");
    await drain();
    // Its next owner's DNS has none of the records.
    ms.dns.mx.clear();
    ms.dns.txt.clear();
    await look(acme, later(DAY));
    expect(await look(acme, later(DAY + 2 * HOUR))).toBe("broken");
    expect(await look(acme, later(30 * DAY))).toBe("broken");
    // The key's trouble is not the domain's.
    const [there] = [...ms.domains.values()].filter((d) => d.name === NAME);
    const verifyDomain: typeof ms.mail.verifyDomain = async (id) => {
      const now = await ms.mail.verifyDomain(id);
      return now && { ...now, verified: true, receiving: false };
    };
    setAgentMailServer({ ...ms.mail, verifyDomain }, null, own());
    ms.next(`PATCH /domains/${there?.id}`, { status: 403, name: "restricted_api_key" });
    await expect(look(acme, later(32 * DAY))).rejects.toThrow(/restricted_api_key/);
    expect(await stateOf(acme)).toBe("broken");
    setAgentMailServer(ms.mail, null, own());
    expect((await refusal(add(globex))).code).toBe("agent_mail.domain_taken");
    expect(await look(acme, later(33 * DAY))).toBe("expired");
    expect(await getOwnDomain(f.db, acme.owner, acme.org)).toMatchObject({
      inUse: false,
      moving: 0,
      records: null,
      wasReady: true,
    });
    expect(await address(ada.id)).toBe("ada@acme.agents.example.com");
    await drain(later(34 * DAY));
    expect([inboxes(), names()]).toEqual([["ada@acme.agents.example.com"], ["agents.example.com"]]);
    const [last] = (await f.db.select().from(schema.auditLog)).filter((row) => row.details.op === "given_up");
    expect(last).toMatchObject({ actorType: "system", orgId: acme.org });

    const next = await add(globex);
    publish(next, "proof");
    expect(await look(globex)).toBe("pending");
    ms.publish(next.records?.filter((r) => r.purpose === "proof") ?? []);
    expect(await look(globex)).toBe("ready");
  });

  test("two that check at the same instant, both with their proof there: one gets it", async () => {
    publish(await add(acme));
    publish(await add(globex));
    const mine = await getOwnDomain(f.db, acme.owner, acme.org);
    ms.publish(mine?.records?.filter((r) => r.purpose === "proof") ?? []);
    await Promise.all([look(acme), look(globex)]);
    expect([await stateOf(acme), await stateOf(globex)].sort()).toEqual(["expired", "ready"]);
  });

  test("another asks while the first one is being looked at: the first waits for its proof", async () => {
    publish(await add(acme));
    let asked = false;
    const mx: typeof ms.resolver.mx = async (name) => {
      if (!asked) {
        asked = true;
        await add(globex);
      }
      return ms.resolver.mx(name);
    };
    setAgentMailServer(ms.mail, null, { ...own(), dns: { ...ms.resolver, mx } });
    expect(await look(acme)).toBe("pending");
    expect(asked).toBe(true);
    expect(await look(acme)).toBe("pending");
    ms.publish((await getOwnDomain(f.db, acme.owner, acme.org))?.records?.filter((r) => r.purpose === "proof") ?? []);
    expect(await look(acme)).toBe("ready");
  });

  test("one another workspace has is refused before the provider is asked, and nothing says whose it is", async () => {
    await readyDomain(globex);
    const calls = ms.calls.length;
    const held = await refusal(add(acme));
    expect(ms.calls.length).toBe(calls);
    // Another team of the provider has this one.
    ms.elsewhere.add("example.edu");
    const elsewhere = await refusal(add(acme, "example.edu"));
    // This one is in our team, and nobody here asked for it.
    await byHand("example.info");
    const operators = await refusal(add(acme, "example.info"));
    for (const { code, message, params } of [held, elsewhere, operators])
      expect({ code, message, params }).toEqual({
        code: "agent_mail.domain_taken",
        message: held.message,
        params: undefined,
      });
    expect(held.message).not.toMatch(/globex|workspace/i);
    expect(await rowOf(acme)).toBeUndefined();
    await drain();
    expect(names()).toContain("example.info");
  });

  test("a domain that turned up at the provider while nobody could ask is never taken over, nor deleted", async () => {
    ms.next("GET /domains", "unreachable", 2);
    expect(await add(acme)).toMatchObject({ state: "pending", records: null });
    await byHand(NAME);
    expect(await look(acme)).toBe("expired");
    await drain();
    expect(names()).toContain(NAME);
  });

  test("names that are nobody's to claim are refused", async () => {
    for (const name of [
      "agents.example.com",
      "acme.agents.example.com",
      "chat.example.net",
      "example.net",
      "gmail.com",
      "yahoo.co.uk",
      "192.0.2.7",
      "[2001:db8::1]",
      "localhost",
      "com",
      "co.uk",
      "ada@example.org",
      "exa mple.org",
      // Each label is one more DNS lookup.
      "a.b.c.d.e.example.org",
      `${"a.".repeat(120)}example.org`,
      "-a.example.org",
      "printer.local",
      // Above the server's own: its operator's, never a workspace's.
      "example.com",
      "",
    ])
      expect([name, (await refusal(add(acme, name))).code]).toEqual([name, "agent_mail.domain_invalid"]);
    expect(await add(acme, "müller-example.de")).toMatchObject({ domain: "xn--mller-example-wob.de" });
    ms.dns.ns.set("c.d.example.org", ["ns1.host.example"]).set(NAME, ["ns2.host.example"]);
    expect(await add(globex, "a.b.c.d.example.org")).toMatchObject({
      zone: "c.d.example.org",
      nameServers: ["ns1.host.example"],
    });
  });

  test("asked for inside a transaction, nothing goes over the network: that is asked before it", async () => {
    ms.dns.mx.set("example.edu", [{ host: "mx.mail.example.edu", priority: 1 }]);
    expect((await refusal(checkNewDomain("example.edu"))).code).toBe("agent_mail.domain_has_email");
    expect((await refusal(checkNewDomain("gmail.com"))).code).toBe("agent_mail.domain_invalid");
    await checkNewDomain(NAME);
    let lookups = 0;
    const counted = async () => {
      lookups++;
      return [];
    };
    const dns = { mx: counted, txt: counted, ns: counted };
    setAgentMailServer(ms.mail, null, { ...own(), dns });
    const calls = ms.calls.length;
    const asked = await addOwnDomain(f.db, acme.owner, acme.org, NAME, { later: true });
    expect([asked.records, lookups, ms.calls.length]).toEqual([null, 0, calls]);
    // Its job is not taken for a second look.
    await drain();
    expect((await getOwnDomain(f.db, acme.owner, acme.org))?.records).toHaveLength(5);
  });
});

describe("a domain with other email", () => {
  test("whose MX is somewhere else is refused, with a name to use instead", async () => {
    ms.dns.mx.set(NAME, [{ host: "mx.mail.example.edu", priority: 1 }]);
    const refused = await refusal(add(acme));
    expect(refused).toMatchObject({
      code: "agent_mail.domain_has_email",
      params: { suggestion: "agents.example.org" },
    });
    expect(ms.calls.some((c) => c.method === "POST")).toBe(false);
    expect(await rowOf(acme)).toBeUndefined();
    expect((await add(acme, "agents.example.org")).state).toBe("pending");
  });

  test("a root with no email, one that says so, and one that is ours already are fine", async () => {
    ms.dns.mx.set("example.edu", [{ host: "", priority: 0 }]);
    expect((await add(acme, "example.edu")).state).toBe("pending");
    ms.dns.mx.set(NAME, [{ host: ms.mxHost, priority: 5 }]);
    expect((await add(globex)).state).toBe("pending");
  });

  test("a record the resolver here says isn't there is, once the provider sees it, and gone when neither does", async () => {
    publish(await add(acme));
    setAgentMailServer(ms.mail, null, { ...own(), dns: { ...ms.resolver, mx: async () => [] } });
    expect(await look(acme)).toBe("ready");
    ms.dns.mx.delete(NAME);
    await look(acme);
    const { records } = (await getOwnDomain(f.db, acme.owner, acme.org)) ?? {};
    expect(records?.find((r) => r.purpose === "receive")?.found).toBe(false);
  });

  test("a tie with another host is never ready, nor is one that comes after another", async () => {
    publish(await add(acme), "receive");
    const other = { host: "mx.mail.example.edu", priority: 10 };
    const receive = async () =>
      (await getOwnDomain(f.db, acme.owner, acme.org))?.records?.find((r) => r.purpose === "receive");
    ms.dns.mx.set(NAME, [{ host: ms.mxHost, priority: 10 }, other]);
    expect(await look(acme)).toBe("pending");
    // Said by name: the record they were asked for is there, and only the other one has to go.
    expect(await receive()).toMatchObject({ found: true, conflict: other.host });
    ms.dns.down = true;
    await look(acme);
    expect(await receive()).toMatchObject({ found: true, conflict: other.host });
    ms.dns.down = false;
    ms.dns.mx.set(NAME, [{ host: ms.mxHost, priority: 20 }, other]);
    expect(await look(acme)).toBe("pending");
    ms.dns.mx.set(NAME, [
      { host: ms.mxHost, priority: 10 },
      { host: "", priority: 0 },
    ]);
    expect(await look(acme)).toBe("pending");
    expect((await receive())?.conflict).toBe(".");
    ms.dns.mx.set(NAME, [other]);
    await look(acme);
    expect(await receive()).toMatchObject({ found: false, conflict: other.host });
    ms.dns.mx.set(NAME, [
      { host: ms.mxHost, priority: 10 },
      { ...other, priority: 20 },
    ]);
    expect(await look(acme)).toBe("ready");
    expect(await receive()).not.toHaveProperty("conflict");
  });
});

test("the zone's name servers follow a move to another host, and stand while nobody answers", async () => {
  const servers = async () => (await getOwnDomain(f.db, acme.owner, acme.org))?.nameServers;
  expect((await add(acme)).nameServers).toBeNull();
  ms.dns.ns.set(NAME, ["ns1.host.example"]);
  await look(acme);
  expect(await servers()).toEqual(["ns1.host.example"]);
  ms.dns.down = true;
  await look(acme);
  expect(await servers()).toEqual(["ns1.host.example"]);
  ms.dns.down = false;
  ms.dns.ns.set(NAME, ["ns1.other.example"]);
  await look(acme);
  expect(await servers()).toEqual(["ns1.other.example"]);
});

describe("the provider's side", () => {
  test("an answer that got lost is found again, and no second domain is made", async () => {
    ms.next("POST /domains", "lost");
    expect(await add(acme)).toMatchObject({ state: "pending", records: null });
    await look(acme);
    const found = await getOwnDomain(f.db, acme.owner, acme.org);
    // The proof too: nothing says whose request made it.
    expect(found?.records).toHaveLength(6);
    expect(names()).toEqual(["agents.example.com", NAME]);
    publish(found as OwnDomain);
    await look(acme);
    expect(await look(acme)).toBe("ready");
    await removeOwnDomain(f.db, acme.owner, acme.org);
    await drain();
    expect(names()).toEqual(["agents.example.com"]);
  });

  test("one added there by hand after a request that got no answer is nobody's without the proof, and stays", async () => {
    ms.next("POST /domains", "unreachable");
    await add(acme);
    await byHand(NAME);
    await look(acme);
    const found = await getOwnDomain(f.db, acme.owner, acme.org);
    publish(found as OwnDomain, "proof");
    await look(acme);
    expect(await look(acme)).toBe("pending");
    await removeOwnDomain(f.db, acme.owner, acme.org);
    await drain();
    expect(names()).toContain(NAME);
  });

  test("a request that got no answer keeps no other workspace from the name, and leaves nothing behind", async () => {
    ms.next("POST /domains", "lost");
    await add(acme);
    await look(acme);
    expect(await add(globex)).toMatchObject({ state: "pending" });
    for (const who of [acme, globex]) await removeOwnDomain(f.db, who.owner, who.org);
    await drain();
    expect(names()).toEqual(["agents.example.com"]);
    expect((await add(globex)).records).toHaveLength(6);
  });

  test("past its limit the domain waits as long as it was told to", async () => {
    const limited = { status: 429, name: "rate_limit_exceeded", headers: { "retry-after": "1800" } };
    ms.next("POST /domains", limited, 2);
    expect(await add(acme)).toMatchObject({ state: "pending", records: null });
    const at = later(MINUTE);
    await look(acme, at);
    expect((await rowOf(acme))?.nextCheckAt).toEqual(new Date(at.getTime() + 30 * MINUTE));
    expect(await queueDomainChecks(f.db, later(20 * MINUTE))).toBe(0);
    await look(acme, later(31 * MINUTE));
    expect((await rowOf(acme))?.records).toHaveLength(5);
  });

  test("a name it won't have is the person's to change; its plan's limit is not", async () => {
    ms.next("POST /domains", { status: 422, name: "validation_error" });
    expect((await refusal(add(acme))).code).toBe("agent_mail.domain_invalid");
    expect(await rowOf(acme)).toBeUndefined();
    ms.next("POST /domains", { status: 403, name: "plan_limit_reached" }, 2);
    expect(await add(globex)).toMatchObject({ state: "pending", records: null });
    await expect(look(globex)).rejects.toThrow(/plan_limit_reached/);
    expect(await look(globex)).toBe("pending");
  });

  test("looked at every minute at first, then less; one look in ten seconds whoever asks", async () => {
    await add(acme);
    await queueDomainChecks(f.db, later(2 * MINUTE));
    expect((await rowOf(acme))?.nextCheckAt.getTime()).toBeLessThan(later(3 * MINUTE + 1).getTime());
    await queueDomainChecks(f.db, later(30 * MINUTE));
    expect((await rowOf(acme))?.nextCheckAt.getTime()).toBeGreaterThan(later(39 * MINUTE).getTime());
    const calls = ms.calls.length;
    await checkOwnDomain(f.db, acme.owner, acme.org);
    expect(ms.calls.length).toBe(calls);
    await f.db.update(agentMailDomains).set({ checkedAt: later(-MINUTE) });
    await checkOwnDomain(f.db, acme.owner, acme.org);
    const looked = ms.calls.length;
    expect(looked).toBeGreaterThan(calls);
    await checkOwnDomain(f.db, acme.owner, acme.org);
    await drain();
    expect(ms.calls.length).toBe(looked);
  });

  test("never finished in three days it expires, and starting again gives other records", async () => {
    const before = await add(acme);
    publish(before, "receive");
    expect(await look(acme)).toBe("pending");
    expect(await look(acme, later(72 * HOUR + MINUTE))).toBe("expired");
    expect(await getOwnDomain(f.db, acme.owner, acme.org)).toMatchObject({
      records: null,
      expiresAt: null,
      wasReady: false,
    });
    await drain();
    expect(names()).toEqual(["agents.example.com"]);
    const again = await add(acme);
    expect(again.state).toBe("pending");
    expect(again.records?.[0]?.value).not.toBe(before.records?.[0]?.value);
    // Nobody else ever asked: no proof.
    expect(again.records?.some((r) => r.purpose === "proof")).toBe(false);
  });

  test("started again on a domain the provider verified for another workspace, it has its three days", async () => {
    const mine = await add(globex);
    await add(acme);
    publish(mine, "proof");
    expect(await look(globex)).toBe("pending");
    const [there] = [...ms.domains.values()].filter((d) => d.name === NAME);
    if (!there) throw new Error("no domain");
    expect(there.verified).toBe(true);
    there.createdAt = later(-73 * HOUR);
    await f.db
      .update(agentMailDomains)
      .set({ expiresAt: later(-HOUR) })
      .where(eq(agentMailDomains.orgId, globex.org));
    expect(await look(globex)).toBe("expired");
    const again = await add(globex);
    expect(again.expiresAt?.getTime()).toBeGreaterThan(later(71 * HOUR).getTime());
    ms.publish(again.records?.filter((r) => r.purpose === "proof") ?? []);
    expect(await look(globex)).toBe("ready");
  });

  test("lost at the provider, or given up there: no record is said to be missing, since none would help", async () => {
    await readyDomain(acme);
    const there = [...ms.domains.values()].find((d) => d.name === NAME);
    if (!there) throw new Error("no domain");
    there.failed = true;
    expect(await look(acme, later(HOUR))).toBe("ready");
    expect(await look(acme, later(2 * HOUR + MINUTE))).toBe("broken");
    expect(await getOwnDomain(f.db, acme.owner, acme.org)).toMatchObject({ state: "broken", records: null });
    there.failed = false;
    expect(await look(acme, later(4 * HOUR))).toBe("ready");
    expect((await getOwnDomain(f.db, acme.owner, acme.org))?.records?.every((r) => r.found)).toBe(true);
    ms.domains.delete(there.id);
    await look(acme, later(5 * HOUR));
    expect(await look(acme, later(6 * HOUR + MINUTE))).toBe("broken");
    expect((await getOwnDomain(f.db, acme.owner, acme.org))?.records).toBeNull();
    // The way out it asks for.
    await removeOwnDomain(f.db, acme.owner, acme.org);
    await drain();
    publish(await add(acme));
    expect(await look(acme)).toBe("ready");
  });

  test("a refusal to receive that isn't about the records is thrown, once what was found is kept", async () => {
    publish(await add(acme));
    ms.next("PATCH /domains", { status: 403, name: "restricted_api_key" });
    await expect(look(acme)).rejects.toThrow(/restricted_api_key/);
    const seen = await getOwnDomain(f.db, acme.owner, acme.org);
    expect([seen?.state, seen?.records?.filter((r) => !r.found)]).toEqual(["pending", []]);
    // Not verified there after all: nothing is wrong but the records.
    ms.next("PATCH /domains", { status: 422, name: "validation_error" });
    expect(await look(acme)).toBe("pending");
    expect(await look(acme)).toBe("ready");
  });

  test("one another workspace still waits for stays at the provider", async () => {
    await add(acme);
    await add(globex);
    await removeOwnDomain(f.db, acme.owner, acme.org);
    await drain();
    expect(names()).toContain(NAME);
    await removeOwnDomain(f.db, globex.owner, globex.org);
    await drain();
    expect(names()).not.toContain(NAME);
  });

  test("so does one found there after a request that got no answer, with the records the other was shown", async () => {
    ms.next("POST /domains", "lost");
    await add(acme);
    await look(acme);
    const shown = await add(globex);
    expect([(await rowOf(acme))?.asked, (await rowOf(globex))?.asked]).toEqual([false, false]);
    await removeOwnDomain(f.db, acme.owner, acme.org);
    await drain();
    expect(names()).toContain(NAME);
    publish(shown);
    await look(globex);
    expect(await look(globex)).toBe("ready");
  });

  test("records gone: broken after two looks an hour apart, back by itself; nobody answering breaks nothing", async () => {
    await readyDomain(acme, { inUse: true });
    const ada = await make("Ada");
    await drain();
    const own = await currentAddress(f.db, ada.id);
    if (!own) throw new Error("no address");
    ms.dns.down = true;
    for (const h of [1, 3, 5]) expect(await look(acme, later(h * HOUR))).toBe("ready");
    ms.dns.down = false;
    const mx = ms.dns.mx.get(NAME) ?? [];
    ms.dns.mx.delete(NAME);
    expect(await look(acme, later(6 * HOUR))).toBe("ready");
    expect(await look(acme, later(6.5 * HOUR))).toBe("ready");
    expect(await sendingWaits(f.db, own)).toBe(false);
    expect(await look(acme, later(7 * HOUR + MINUTE))).toBe("broken");
    expect(await sendingWaits(f.db, own)).toBe(true);
    const seen = await getOwnDomain(f.db, acme.owner, acme.org);
    expect(seen?.records?.filter((r) => !r.found).map((r) => r.purpose)).toEqual(["receive"]);
    // Still its workspace's, and new agents get an address that works.
    expect((await refusal(add(globex))).code).toBe("agent_mail.domain_taken");
    expect(await address((await make("Bob")).id)).toBe("bob@acme.agents.example.com");
    expect(await address(ada.id)).toBe("ada@example.org");
    ms.dns.mx.set(NAME, mx);
    expect(await look(acme, later(8 * HOUR))).toBe("ready");
    await drain();
    expect(await address((await f.db.select().from(agents).where(eq(agents.handle, "bob")))[0]?.id ?? "")).toBe(
      "bob@example.org",
    );
  });
});

describe("the agents' addresses", () => {
  test("none is on a domain that isn't ready and in use", async () => {
    publish(await add(acme), "receive");
    const early = await make("Early");
    await expect(setOwnDomainInUse(f.db, acme.owner, acme.org, true)).rejects.toThrow(/not all there/);
    ms.dns.mx.set(NAME, [{ host: ms.mxHost, priority: 10 }]);
    expect(await look(acme)).toBe("ready");
    const unused = await make("Unused");
    expect([await address(early.id), await address(unused.id)]).toEqual([
      "early@acme.agents.example.com",
      "unused@acme.agents.example.com",
    ]);
    await setOwnDomainInUse(f.db, acme.owner, acme.org, true);
    // At once, before anyone has moved. A name a certificate authority writes to is never an agent's.
    expect(await address((await make("Postmaster")).id)).toBe("postmaster-agent@example.org");
    expect(await address((await make("Ada", globex)).id)).toBe("ada@globex.agents.example.com");
    await drain();
    expect(await address(early.id)).toBe("early@example.org");
  });

  test("moved, stopped, removed and added again: one working address each at every step, and no email lost", async () => {
    const ada = await make("Ada");
    await setAddressWriters(f.db, ada, { writers: "list", writerRules: ["@example.edu"] });
    await drain();
    const each = async () => {
      const rows = await f.db
        .select({ address: agentAddresses.address, inbox: agentAddresses.inboxId, agent: agentAddresses.agentId })
        .from(agentAddresses)
        .where(and(eq(agentAddresses.orgId, acme.org), agentAddresses.isCurrent));
      expect(new Set(rows.map((r) => r.agent)).size).toBe(rows.length);
      for (const row of rows) expect(ms.inboxes.get(row.inbox ?? "")?.address).toBe(row.address);
      return rows.map((r) => r.address).sort();
    };
    await readyDomain(acme);
    await setOwnDomainInUse(f.db, acme.owner, acme.org, true);
    expect((await getOwnDomain(f.db, acme.owner, acme.org))?.moving).toBe(1);
    await moveAgents(f.db, acme.org);
    // Its new inbox isn't made yet: it goes on writing from the one that works.
    expect(await each()).toEqual(["ada@acme.agents.example.com"]);
    await drain();
    expect(await each()).toEqual(["ada@example.org"]);
    expect((await getOwnDomain(f.db, acme.owner, acme.org))?.moving).toBe(0);
    const rows = await addressesOf(ada.id);
    expect(rows.map((r) => [r.writers, r.writerRules, r.enabled])).toEqual([
      ["list", ["@example.edu"], true],
      ["list", ["@example.edu"], true],
    ]);
    await make("Bob");
    await drain();
    await moveAgents(f.db, acme.org);
    await drain();
    expect(inboxes()).toEqual(["ada@acme.agents.example.com", "ada@example.org", "bob@example.org"]);

    const [home, own] = ["ada@acme.agents.example.com", "ada@example.org"].map((a) =>
      rows.find((r) => r.address === a),
    );
    if (!home || !own) throw new Error("no address");
    const thread = { orgId: acme.org, agentId: ada.id, outsider: true, lastAt: new Date() };
    const [old, here] = await f.db
      .insert(agentMailThreads)
      .values([
        { ...thread, addressId: home.id, providerThreadId: "t-home" },
        { ...thread, addressId: own.id, providerThreadId: "t-own" },
      ])
      .returning();
    if (!old || !here) throw new Error("no threads");
    const item = { orgId: acme.org, agentId: ada.id, direction: "in", state: "received", at: new Date() } as const;
    await f.db.insert(agentMailItems).values([
      { ...item, threadId: old.id, addressId: home.id, providerEmailId: "to-both" },
      { ...item, threadId: here.id, addressId: own.id, providerEmailId: "to-both" },
      { ...item, threadId: here.id, addressId: own.id, providerEmailId: "to-own" },
      { ...item, threadId: here.id, addressId: own.id, direction: "out", state: "sending" },
      // A new one, in no conversation yet.
      { ...item, addressId: own.id, direction: "out", state: "sending", subject: "New" },
    ]);

    await setOwnDomainInUse(f.db, acme.owner, acme.org, false);
    await drain();
    expect(await each()).toEqual(["ada@acme.agents.example.com", "bob@acme.agents.example.com"]);
    // The others go on receiving.
    expect(inboxes()).toHaveLength(4);
    await setOwnDomainInUse(f.db, acme.owner, acme.org, true);
    await drain();
    expect(await each()).toEqual(["ada@example.org", "bob@example.org"]);

    await removeOwnDomain(f.db, acme.owner, acme.org);
    expect(await each()).toEqual(["ada@acme.agents.example.com", "bob@acme.agents.example.com"]);
    await drain();
    expect(inboxes()).toEqual(["ada@acme.agents.example.com", "bob@acme.agents.example.com"]);
    expect(names()).toEqual(["agents.example.com"]);
    const threads = await f.db.select().from(agentMailThreads).orderBy(agentMailThreads.lastAt, agentMailThreads.id);
    expect(threads.map((t) => [t.subject, t.addressId, isGoneThread(t)])).toEqual([
      [null, home.id, false],
      [null, home.id, true],
      ["New", home.id, true],
    ]);
    const items = await f.db.select().from(agentMailItems).where(eq(agentMailItems.threadId, here.id));
    expect(items.map((i) => [i.providerEmailId, i.addressId, i.state, i.reason]).sort()).toEqual([
      [null, home.id, "failed", "address_gone"],
      // The email that came to both is on the address it went to first; this copy keeps its conversation.
      ["to-both", null, "received", null],
      ["to-own", home.id, "received", null],
    ]);
    expect(await f.db.$count(agentMailItems, eq(agentMailItems.threadId, old.id))).toBe(1);
    expect(await getOwnDomain(f.db, acme.owner, acme.org)).toBeNull();

    ms.dns.txt.clear();
    ms.dns.mx.clear();
    const again = await add(acme);
    publish(again);
    expect(await look(acme)).toBe("ready");
    await setOwnDomainInUse(f.db, acme.owner, acme.org, true);
    await drain();
    expect(await each()).toEqual(["ada@example.org", "bob@example.org"]);
  });

  test("removed before a new agent ever had another address: it gets one, and keeps an address meanwhile", async () => {
    await readyDomain(acme, { inUse: true });
    const born = await make("Born");
    const off = await make("Quiet");
    await setAddressEnabled(f.db, off, false);
    await drain();
    await removeOwnDomain(f.db, acme.owner, acme.org);
    expect(await address(born.id)).toBe("born@acme.agents.example.com");
    expect((await currentAddress(f.db, off.id))?.enabled).toBe(false);
    await drain();
    expect(inboxes()).toEqual(["born@acme.agents.example.com"]);
  });

  test("off the domain though the job stopped halfway, or its email was turned off before the inbox was made", async () => {
    await readyDomain(acme, { inUse: true });
    const [bob, cat] = [await make("Bob"), await make("Cat")];
    await drain();
    await setOwnDomainInUse(f.db, acme.owner, acme.org, false);
    await moveAgents(f.db, acme.org);
    const home = async (id: string) => (await addressesOf(id)).find((row) => !row.domainId);
    // The process died right after the inbox was saved: the job runs again.
    const { inboxId } = await ms.mail.createInbox({ address: (await home(bob.id))?.address ?? "", fromNames: ["Bob"] });
    await f.db
      .update(agentAddresses)
      .set({ inboxId, state: "ready" })
      .where(eq(agentAddresses.id, (await home(bob.id))?.id ?? ""));
    await setAddressEnabled(f.db, cat, false);
    const provision = f.handlers[AGENT_MAIL_PROVISION_JOB] as never;
    await drainOutbox(f.db, { [AGENT_MAIL_PROVISION_JOB]: provision });
    expect([await address(bob.id), await address(cat.id)]).toEqual([
      "bob@acme.agents.example.com",
      "cat@acme.agents.example.com",
    ]);

    // No job left at all: the daily look brings them back.
    const isHome = isNull(agentAddresses.domainId);
    await f.db.update(agentAddresses).set({ isCurrent: false });
    await f.db.update(agentAddresses).set({ isCurrent: true }).where(not(isHome));
    expect((await getOwnDomain(f.db, acme.owner, acme.org))?.moving).toBe(2);
    await look(acme, later(DAY));
    await drain();
    expect((await getOwnDomain(f.db, acme.owner, acme.org))?.moving).toBe(0);
  });

  test("an inbox refused because the records went is asked for again once they are back", async () => {
    await readyDomain(acme, { inUse: true });
    const [mx, txt] = [new Map(ms.dns.mx), new Map(ms.dns.txt)];
    ms.dns.mx.clear();
    ms.dns.txt.clear();
    const there = [...ms.domains.values()].find((d) => d.name === NAME);
    await ms.mail.verifyDomain(there?.id ?? "");
    const eve = await make("Eve");
    await drain();
    expect(await currentAddress(f.db, eve.id)).toMatchObject({ address: "eve@example.org", state: "creating" });
    // Looked at now, though a ready one's turn is once a day.
    expect(await queueDomainChecks(f.db, later(MINUTE))).toBe(1);
    await look(acme, later(MINUTE));
    expect(await look(acme, later(2 * HOUR))).toBe("broken");
    for (const [name, value] of mx) ms.dns.mx.set(name, value);
    for (const [name, value] of txt) ms.dns.txt.set(name, value);
    expect(await look(acme, later(3 * HOUR))).toBe("ready");
    await createAgentMailSweep(f.db)(later(3 * HOUR + MINUTE));
    await drain(later(4 * HOUR));
    expect((await currentAddress(f.db, eve.id))?.state).toBe("ready");
  });

  test("an agent deleted and made again gets its address back, once the old inbox is gone and never the old one", async () => {
    await readyDomain(acme, { inUse: true });
    const first = await make("Support");
    await drain();
    const [gone] = await addressesOf(first.id);
    if (!gone?.inboxId) throw new Error("no inbox");
    await deleteAgent({ db: f.db, pubsub: f.pubsub }, acme.owner, acme.org, first.id);
    const second = await make("Support");
    expect(await address(second.id)).toBe("support@example.org");
    // The new one's inbox is asked for first.
    const only = (kind: string) => drainOutbox(f.db, { [kind]: f.handlers[kind] as never });
    await only(AGENT_MAIL_PROVISION_JOB);
    expect((await currentAddress(f.db, second.id))?.inboxId).toBeNull();
    await only(AGENT_MAIL_RELEASE_JOB);
    expect(inboxes()).toEqual([]);
    await drain(later(MINUTE));
    const live = await currentAddress(f.db, second.id);
    expect(live?.inboxId).toBeTruthy();
    expect(live?.inboxId).not.toBe(gone.inboxId);

    // Releases that come late, with the old inbox's id, the live one's, and none.
    for (const inboxId of [gone.inboxId, live?.inboxId ?? "", null])
      await releaseLate(f.db, { id: gone.id, address: gone.address, inboxId });
    await drain(later(MINUTE));
    expect([...ms.inboxes.keys()]).toEqual([live?.inboxId ?? ""]);

    // The same address goes a second time: remembered jobs don't keep its inbox there.
    await deleteAgent({ db: f.db, pubsub: f.pubsub }, acme.owner, acme.org, second.id);
    await drain(later(MINUTE));
    expect(inboxes()).toEqual([]);
  });

  test("two agents of one name over time share no address", async () => {
    await readyDomain(acme, { inUse: true });
    const first = await make("Ada");
    await f.db.update(agents).set({ handle: "grace" }).where(eq(agents.id, first.id));
    const second = await make("Ada");
    expect([await address(first.id), await address(second.id)]).toEqual(["ada@example.org", "ada-2@example.org"]);
  });

  test("the switch and who may write hold for every address an agent has", async () => {
    const ada = await make("Ada");
    await drain();
    await readyDomain(acme, { inUse: true });
    expect(inboxes()).toHaveLength(2);
    await setAddressEnabled(f.db, ada, false);
    expect((await addressesOf(ada.id)).map((r) => r.enabled)).toEqual([false, false]);
    const on = await setAddressEnabled(f.db, ada, true);
    expect(on?.address).toBe("ada@example.org");
    const rows = await addressesOf(ada.id);
    expect(rows.map((r) => r.enabled)).toEqual([true, true]);
    // Email that came to either while it was off stays out.
    expect(rows.every((r) => r.receivesFrom.getTime() > r.createdAt.getTime())).toBe(true);
    const issued = await issuedBy(() => setAddressWriters(f.db, ada, { writers: "team", writerRules: [] }));
    expect((await addressesOf(ada.id)).map((r) => r.writers)).toEqual(["team", "team"]);
    // The agent is held first, or a move under way would keep the old answer on the address it makes; and never in a
    // way that has the agent's new messages wait, whose foreign keys ask for a key share.
    const [held, written] = ["for no key update", 'update "agent_addresses"'].map((part) =>
      issued.findIndex((query) => query.includes(part)),
    );
    expect(held).toBeGreaterThanOrEqual(0);
    expect(written).toBeGreaterThan(held ?? 0);
  });

  test("the app's switches and lists reach every address too, and show the one the agent writes from", async () => {
    const [ada, bob] = [await make("Ada"), await make("Bob")];
    await drain();
    await readyDomain(acme, { inUse: true });
    const [at, all] = [[f.db, acme.owner, acme.org] as const, { agentIds: "all" as const }];
    const both = async (id: string) =>
      (await addressesOf(id)).map((r) => [r.enabled, r.writers, r.writerRules.join()]).sort();
    expect((await agentEmails(f.db, acme.org)).get(ada.id)).toEqual({ address: "ada@example.org", state: "on" });

    await updateAgentEmail(...at, ada.id, { writers: "list", writerRules: ["@example.edu"] });
    // Only what is given changes.
    const saved = await updateAgentEmail(...at, ada.id, { enabled: false, writerRules: ["bia@example.edu"] });
    expect(saved).toMatchObject({ address: "ada@example.org", state: "off", writers: "list" });
    expect(await both(ada.id)).toEqual(Array(2).fill([false, "list", "bia@example.edu"]));

    const off = await updateWorkspaceEmail(...at, { ...all, enabled: false });
    expect(off.agents.map((a) => a.address)).toContain("bob@example.org");
    expect([ada, bob].map(({ id }) => off.changed.includes(id))).toEqual([false, true]);
    expect(await both(bob.id)).toEqual(Array(2).fill([false, "anyone", ""]));
    await updateWorkspaceEmail(...at, { ...all, enabled: true });
    expect([...(await both(ada.id)), ...(await both(bob.id))].every(([enabled]) => enabled)).toBe(true);
  });

  test("a switch of many holds the domain, then the agents, before it changes an address", async () => {
    await make("Ada");
    await readyDomain(acme, { inUse: true });
    const issued = await issuedBy(() =>
      updateWorkspaceEmail(f.db, acme.owner, acme.org, { agentIds: "all", enabled: false }),
    );
    // Else a move under way would leave the old answer on the address it makes, or each would wait for the other.
    const order = ["for share", "for no key update", 'update "agent_addresses"'].map((part) =>
      issued.findIndex((query) => query.includes(part)),
    );
    expect(order[0]).toBeGreaterThanOrEqual(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("what a new agent's address ends with follows the domain, on every screen that says it", async () => {
    const says = async () => [
      (await listMemberships(f.db, acme.owner)).find((m) => m.orgId === acme.org)?.agentMail?.suffix,
      (await getWorkspaceEmail(f.db, acme.owner, acme.org)).suffix,
    ];
    await make("Ada");
    const home = Array(2).fill("@acme.agents.example.com");
    await readyDomain();
    expect(await says()).toEqual(home);
    await setOwnDomainInUse(f.db, acme.owner, acme.org, true);
    expect(await says()).toEqual(["@example.org", "@example.org"]);
    // While it is broken a new agent gets one on the server's.
    await f.db.update(agentMailDomains).set({ state: "broken" });
    expect(await says()).toEqual(home);
    expect(await address((await make("Bob")).id)).toBe("bob@acme.agents.example.com");
  });

  /** 1,000 agents with a working address each. */
  async function thousandAgents(domain: string, domainId: string | null = null) {
    const many = Array.from({ length: 1000 }, (_, i) => ({
      orgId: acme.org,
      name: `Agent ${i}`,
      handle: `agent-${i}`,
      ...MODEL,
    }));
    const made = await f.db.insert(agents).values(many).returning({ id: agents.id });
    await f.db.insert(agentAddresses).values(
      made.map(({ id }, i) => ({
        orgId: acme.org,
        agentId: id,
        domainId,
        address: `agent-${i}@${domain}`,
        inboxId: crypto.randomUUID(),
        state: "ready" as const,
      })),
    );
  }

  /** So many inboxes asked for, never more in an hour than the provider makes, with room for others. */
  async function paced(count: number) {
    const jobs = await f.db.select().from(outbox).where(eq(outbox.kind, AGENT_MAIL_PROVISION_JOB));
    const times = jobs.map((j) => j.nextAttemptAt.getTime()).sort((a, b) => a - b);
    expect(times).toHaveLength(count);
    for (const from of new Set(times)) {
      expect(times.filter((t) => t >= from && t < from + HOUR).length).toBeLessThanOrEqual(500);
    }
  }

  test("1,000 agents move within what the provider makes in an hour", async () => {
    await readyDomain(acme);
    await thousandAgents("acme.agents.example.com");
    await setOwnDomainInUse(f.db, acme.owner, acme.org, true);
    await moveAgents(f.db, acme.org);
    // Again, as a retried job would: nothing is asked for twice.
    await moveAgents(f.db, acme.org);
    await paced(1000);
    // With the first hundred made, none that waits its turn is taken for stuck.
    const first = and(isNull(agentAddresses.inboxId), lt(agentAddresses.updatedAt, later(MINUTE)));
    const firsts = await f.db
      .update(agentAddresses)
      .set({ state: "ready", inboxId: agentAddresses.address })
      .where(first)
      .returning();
    expect(firsts).toHaveLength(100);
    await createAgentMailSweep(f.db)(later(20 * MINUTE));
    expect(await f.db.$count(agentAddresses, gt(agentAddresses.attempt, 0))).toBe(0);
  }, 60_000);

  test("1,000 agents that only had an address on it leave a removed domain at the same pace", async () => {
    await readyDomain(acme);
    await setOwnDomainInUse(f.db, acme.owner, acme.org, true);
    await thousandAgents(NAME, (await rowOf(acme))?.id);
    await removeOwnDomain(f.db, acme.owner, acme.org);
    await paced(1000);
    expect(await f.db.$count(agentAddresses, and(agentAddresses.isCurrent, isNull(agentAddresses.domainId)))).toBe(
      1000,
    );
  }, 120_000);

  test("agents that keep an address leave a removed domain in no more statements than one of them", async () => {
    const leaving = async (n: number) => {
      await readyDomain(acme);
      await setOwnDomainInUse(f.db, acme.owner, acme.org, true);
      for (let i = 0; i < n; i++) {
        const agent = await make(`Agent${n}x${i}`);
        await f.db.insert(agentAddresses).values({
          orgId: acme.org,
          agentId: agent.id,
          address: `agent${n}x${i}@acme.agents.example.com`,
          state: "ready",
          inboxId: crypto.randomUUID(),
          isCurrent: false,
        });
      }
      const { queries } = await countQueries(() => removeOwnDomain(f.db, acme.owner, acme.org));
      await drain();
      return queries;
    };
    const one = await leaving(1);
    expect(await leaving(12)).toBe(one);
    expect(await f.db.$count(agentAddresses, isNotNull(agentAddresses.domainId))).toBe(0);
  });

  test("told to come back later, an inbox is made then and no attempt is spent", async () => {
    await readyDomain(acme, { inUse: true });
    const ada = await make("Ada");
    ms.next("POST /inboxes", { status: 429, name: "rate_limit_exceeded", headers: { "retry-after": "1800" } }, 9);
    for (let n = 0; n < 9; n++) await drain(later(n * 31 * MINUTE));
    expect((await currentAddress(f.db, ada.id))?.state).toBe("creating");
    await drain(later(10 * 31 * MINUTE));
    expect((await currentAddress(f.db, ada.id))?.state).toBe("ready");
  });
});

describe("the end of a workspace", () => {
  test("deleted for good, its domain goes at the provider with its inboxes", async () => {
    await readyDomain(acme, { inUse: true });
    await make("Ada");
    await drain();
    await scheduleDeletion({ db: f.db }, acme.owner, acme.org, "owner");
    await f.db
      .update(schema.organizations)
      .set({ deletionDueAt: later(-MINUTE) })
      .where(eq(schema.organizations.id, acme.org));
    expect(await purgeWorkspace({ db: f.db }, acme.org)).toBe(true);
    await drain();
    expect(inboxes()).toEqual([]);
    expect(names()).toEqual(["agents.example.com"]);
    expect((await add(globex)).records?.some((r) => r.purpose === "proof")).toBe(true);
  });

  test("reset, it starts without one", async () => {
    await readyDomain(acme, { inUse: true });
    await make("Ada");
    await drain();
    await requestReset(f.db, acme.owner, acme.org);
    expect(await resetWorkspace({ db: f.db, pubsub: f.pubsub }, acme.org)).toBe(true);
    await drain();
    expect(names()).toEqual(["agents.example.com"]);
    expect(await rowOf(acme)).toBeUndefined();
  });
});

describe("who may", () => {
  test("only who configures the workspace, five new domains a day, one at a time", async () => {
    const rui = await addUser(f.db, "rui");
    await f.db.insert(schema.organizationMembers).values({ orgId: acme.org, userId: rui.id, role: "member" });
    for (const work of [
      () => getOwnDomain(f.db, rui.id, acme.org),
      () => addOwnDomain(f.db, rui.id, acme.org, NAME),
      () => checkOwnDomain(f.db, rui.id, acme.org),
      () => setOwnDomainInUse(f.db, rui.id, acme.org, true),
      () => removeOwnDomain(f.db, rui.id, acme.org),
    ])
      expect((await refusal(work())).code).toMatch(/forbidden/);
    for (let n = 1; n <= 5; n++) {
      await add(acme, `team${n}.example.org`);
      expect((await refusal(add(acme, "other.example.org"))).code).toBe("agent_mail.domain_exists");
      await removeOwnDomain(f.db, acme.owner, acme.org);
    }
    expect((await refusal(add(acme))).code).toBe("agent_mail.domain_limit");
    const log = await f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "workspace.email_domain_changed"));
    expect(log.map((row) => row.details.op)).toEqual(Array.from({ length: 5 }, () => ["added", "removed"]).flat());
  });

  test("nothing is asked, read or shown where the operator didn't turn it on", async () => {
    setAgentMailServer(ms.mail, null, own([globex.org]));
    expect([ownDomainAllowed(acme.org), ownDomainAllowed(globex.org)]).toEqual([false, true]);
    const said = await Promise.all([acme, globex].map((w) => listMemberships(f.db, w.owner)));
    expect(said.map(([m]) => m?.agentMail?.ownDomain)).toEqual([false, true]);
    expect((await refusal(add(acme))).code).toBe("agent_mail.off");
    setAgentMailServer(ms.mail);
    expect(ownDomainAllowed(globex.org)).toBe(false);
    setAgentMailServer(ms.mail, [globex.org], own());
    expect(ownDomainAllowed(acme.org)).toBe(false);
    expect((await refusal(getOwnDomain(f.db, acme.owner, acme.org))).code).toBe("agent_mail.off");
    expect(ms.calls).toEqual([]);
    setAgentMailServer(null);
    const issued = await issuedBy(async () => {
      expect(await queueDomainChecks(f.db)).toBe(0);
      await checkDomain(f.db, crypto.randomUUID());
      await make("Ada");
    });
    expect(issued.filter((query) => /agent_mail|agent_addresses/.test(query))).toEqual([]);
  });

  test("a domain of a workspace that lost the feature is left as it is", async () => {
    await readyDomain(acme, { inUse: true });
    setAgentMailServer(ms.mail, [globex.org], own());
    expect(await queueDomainChecks(f.db, later(48 * HOUR))).toBe(0);
    await f.db.transaction((tx) => addressForNewAgent(tx as never, { id: f.agent.id, orgId: acme.org }));
    expect(await giveAddress(f.db, { id: f.agent.id, orgId: acme.org })).toBeNull();
    expect(await stateOf(acme)).toBe("ready");
    expect(
      await f.db
        .select()
        .from(agentAddresses)
        .where(inArray(agentAddresses.agentId, [f.agent.id])),
    ).toEqual([]);
  });
});
