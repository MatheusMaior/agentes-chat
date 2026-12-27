import { afterEach, describe, expect, jest, test } from "bun:test";
import { createDomainDns, type DnsResolver } from "../src/domain-dns";

/** By `TYPE name`; an Error is what the lookup throws, and a name server says "nothing" of what isn't here. */
type Records = Record<string, unknown[] | Error | Promise<unknown[]>>;

const failure = (code: string) => Object.assign(new Error(`query ${code}`), { code });
const MACHINE = "machine";
const NS1 = "93.184.216.1";
const NS2 = "93.184.216.2";
const NS3 = "2606:4700::53";
const SOA = [{ nsname: "ns1.example.net" }];
const settle = async () => {
  for (let n = 0; n < 50; n++) await Promise.resolve();
};
const mx = (exchange: string) => [{ exchange, priority: 10 }];

/** A world where `example.org` is served by `ns1.example.net` and nothing else is known. */
const world = (machine: Records = {}, servers: Record<string, Records | Error | "silent"> = {}) => {
  const all: Record<string, Records | Error | "silent"> = {
    [MACHINE]: { "NS example.org": ["ns1.example.net"], "A ns1.example.net": [NS1], ...machine },
    ...servers,
  };
  const asked: string[] = [];
  const newResolver = (): DnsResolver => {
    let at = MACHINE;
    const look = async (type: string, name: string): Promise<never> => {
      asked.push(`${at} ${type} ${name}`);
      const has = all[at] ?? failure("ETIMEOUT");
      if (has === "silent") return new Promise<never>(() => {});
      if (has instanceof Error) throw has;
      const answer = has[`${type} ${name}`] ?? failure("ENOTFOUND");
      if (answer instanceof Error) throw answer;
      return answer as never;
    };
    return {
      setServers: ([address = ""]) => {
        at = address;
      },
      resolve4: ((name: string) => look("A", name)) as DnsResolver["resolve4"],
      resolve6: ((name: string) => look("AAAA", name)) as DnsResolver["resolve6"],
      resolveCname: (name) => look("CNAME", name),
      resolveMx: (name) => look("MX", name),
      resolveNs: (name) => look("NS", name),
      resolveSoa: (name) => look("SOA", name),
      resolveTxt: (name) => look("TXT", name),
    };
  };
  const dns = createDomainDns((address) => /^(10|127)\.|^::1$/.test(address), newResolver);
  return { dns, asked, sentTo: () => new Set(asked.map((line) => line.split(" ")[0])) };
};

describe("a domain's records", () => {
  test("are what its own name servers say, whatever the machine's resolver remembers", async () => {
    const { dns, asked } = world(
      {},
      {
        [NS1]: {
          "MX agents.example.org": mx("MX.mail.example.net"),
          "TXT _agentes.agents.example.org": [["agentes-", "verify=abc"], ["other"]],
        },
      },
    );
    expect(await dns.mx("agents.example.org")).toEqual([{ host: "mx.mail.example.net", priority: 10 }]);
    expect(await dns.txt("_agentes.agents.example.org")).toEqual(["agentes-verify=abc", "other"]);
    expect(asked).not.toContain(`${MACHINE} MX agents.example.org`);
    expect(asked).not.toContain(`${MACHINE} TXT _agentes.agents.example.org`);
  });

  test("a zone's name servers are read the one way, and a name that is no zone has none", async () => {
    const { dns } = world({ "NS example.com": ["NS1.Host.Example.", "ns2.host.example"] });
    expect(await dns.ns("example.com")).toEqual(["ns1.host.example", "ns2.host.example"]);
    expect(await dns.ns("mail.example.com")).toEqual([]);
  });

  test("those servers don't have are missing only once the machine's resolver says so too", async () => {
    // The answer of a server that hands the name on to a zone below, which names no name servers of its own.
    const servers = { [NS1]: { "SOA example.org": SOA } };
    const name = "agents.example.org";
    expect(await world({ [`MX ${name}`]: mx("mx.example.net") }, servers).dns.mx(name)).toHaveLength(1);
    expect(await world({}, servers).dns.mx(name)).toEqual([]);
    await expect(world({ [`MX ${name}`]: failure("ESERVFAIL") }, servers).dns.mx(name)).rejects.toThrow("ESERVFAIL");
  });

  test("of a subdomain with name servers of its own come from those", async () => {
    const { dns, sentTo } = world(
      { "NS agents.example.org": ["ns2.example.net"], "A ns2.example.net": [NS2] },
      { [NS1]: { "SOA example.org": SOA }, [NS2]: { "MX agents.example.org": mx("mx.example.net") } },
    );
    expect(await dns.mx("agents.example.org")).toHaveLength(1);
    expect(sentTo()).toEqual(new Set([MACHINE, NS2]));
  });

  test("are not asked of the zone above when the closer one can't be looked up", async () => {
    const { dns, sentTo } = world(
      { "NS agents.example.org": failure("ESERVFAIL"), "MX agents.example.org": failure("ESERVFAIL") },
      { [NS1]: { "SOA example.org": SOA } },
    );
    await expect(dns.mx("agents.example.org")).rejects.toThrow("ESERVFAIL");
    expect(sentTo()).toEqual(new Set([MACHINE]));
  });

  test("behind an alias are looked up in the zone it points to", async () => {
    const { dns } = world(
      {
        "NS example.com": ["ns2.example.net"],
        "A ns2.example.net": [NS2],
        // A resolver follows the alias for any type: these are not the name servers of `_agentes.example.org`.
        "NS _agentes.example.org": ["ns2.example.net"],
        "CNAME _agentes.example.org": ["proof.example.com"],
      },
      {
        [NS1]: { "CNAME _agentes.example.org": ["proof.example.com"] },
        [NS2]: { "TXT proof.example.com": [["agentes-verify=abc"]] },
      },
    );
    expect(await dns.txt("_agentes.example.org")).toEqual(["agentes-verify=abc"]);
  });

  test("behind aliases that go round end at the machine's resolver", async () => {
    const { dns, asked } = world(
      { "TXT a.example.org": failure("ESERVFAIL") },
      { [NS1]: { "CNAME a.example.org": ["b.example.org"], "CNAME b.example.org": ["a.example.org"] } },
    );
    await expect(dns.txt("a.example.org")).rejects.toThrow("ESERVFAIL");
    expect(asked.filter((line) => line.startsWith(`${NS1} TXT`))).toHaveLength(4);
  });
});

describe("name servers", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  const two = { "NS example.org": ["ns1.example.net", "ns2.example.net"], "A ns2.example.net": [NS2] };

  test.each([
    ["refuses", failure("EREFUSED")],
    ["doesn't answer", failure("ETIMEOUT")],
    ["doesn't have the zone", {}],
  ])("one that %s leaves it to the next", async (_, first) => {
    const { dns } = world(two, { [NS1]: first, [NS2]: { "MX example.org": mx("mx.example.net") } });
    expect(await dns.mx("example.org")).toHaveLength(1);
  });

  test("with IPv6 addresses only are asked there", async () => {
    const { dns } = world(
      { "A ns1.example.net": failure("ENOTFOUND"), "AAAA ns1.example.net": [NS3] },
      { [NS3]: { "MX example.org": mx("mx.example.net") } },
    );
    expect(await dns.mx("example.org")).toHaveLength(1);
  });

  test("whose address nobody can find don't hold up the others", async () => {
    jest.useFakeTimers();
    const silent = new Promise<never>(() => {});
    const { dns } = world(
      { ...two, "A ns1.example.net": silent, "AAAA ns1.example.net": silent },
      { [NS2]: { "MX example.org": mx("mx.example.net") } },
    );
    const look = dns.mx("example.org");
    await settle();
    jest.advanceTimersByTime(1000);
    await settle();
    jest.advanceTimersByTime(3000);
    expect(await look).toHaveLength(1);
  });

  test.each([
    ["a name above", (late: Promise<unknown[]>) => world({ "NS a.example.org": late })],
    ["another server", (late: Promise<unknown[]>) => world(two, { [NS1]: { "MX a.example.org": late } })],
  ])("are done with once the time is up: %s is not asked", async (_, slow) => {
    jest.useFakeTimers();
    const late = Promise.withResolvers<unknown[]>();
    const { dns, asked } = slow(late.promise);
    const look = dns.mx("a.example.org");
    await settle();
    jest.advanceTimersByTime(4000);
    expect(await look).toEqual([]);
    const before = [...asked];
    late.reject(failure("ENOTFOUND"));
    await settle();
    expect(asked.slice(before.length).filter((line) => !line.startsWith(NS1))).toEqual([]);
  });

  test("at addresses that aren't public are never sent a query", async () => {
    const inside = { "MX example.org": mx("inside.example.net") };
    const { dns, sentTo } = world(
      {
        "A ns1.example.net": ["10.0.0.5", "127.0.0.1"],
        "AAAA ns1.example.net": ["::1"],
        "MX example.org": mx("mx.example.net"),
      },
      { "10.0.0.5": inside, "127.0.0.1": inside, "::1": inside },
    );
    expect((await dns.mx("example.org"))[0]?.host).toBe("mx.example.net");
    expect(sentTo()).toEqual(new Set([MACHINE]));
  });

  test("are asked four at most, however many a domain lists", async () => {
    const many = Array.from({ length: 30 }, (_, n) => `93.184.217.${n}`);
    const { dns, sentTo } = world({ "A ns1.example.net": many, "MX example.org": mx("mx.example.net") });
    expect(await dns.mx("example.org")).toHaveLength(1);
    expect(sentTo().size).toBe(1 + 4);
  });

  test("have four of their names looked up at most, however many a domain lists", async () => {
    const hosts = Array.from({ length: 30 }, (_, n) => `ns${n}.example.net`);
    const { dns, asked } = world({ "NS example.org": hosts, "MX example.org": mx("mx.example.net") });
    expect(await dns.mx("example.org")).toHaveLength(1);
    expect(asked.filter((line) => / A ns/.test(line))).toHaveLength(4);
  });
});

describe("the machine's resolver", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test("is asked when no name server is found or none answers", async () => {
    const records = { "MX example.org": mx("mx.example.net") };
    expect(await world({ ...records, "NS example.org": failure("ENOTFOUND") }).dns.mx("example.org")).toHaveLength(1);
    expect(await world(records, { [NS1]: failure("EREFUSED") }).dns.mx("example.org")).toHaveLength(1);
    expect(await world({}, { [NS1]: failure("EREFUSED") }).dns.mx("example.org")).toEqual([]);
  });

  test("with no answer either, the lookup throws and nothing reads as missing", async () => {
    const { dns } = world({ "MX example.org": failure("ETIMEOUT"), "TXT example.org": failure("ESERVFAIL") });
    await expect(dns.mx("example.org")).rejects.toThrow("ETIMEOUT");
    await expect(dns.txt("example.org")).rejects.toThrow("ESERVFAIL");
  });

  test("and the name servers together are waited for less than eight seconds", async () => {
    jest.useFakeTimers();
    const { dns, asked } = world({}, { [MACHINE]: "silent" });
    let ended = "";
    const look = dns.mx("example.org").catch((error) => {
      ended = error.code;
    });
    jest.advanceTimersByTime(4000);
    await settle();
    expect([ended, asked.at(-1)]).toEqual(["", `${MACHINE} MX example.org`]);
    jest.advanceTimersByTime(3900);
    await look;
    expect(ended).toBe("ETIMEOUT");
  });
});
