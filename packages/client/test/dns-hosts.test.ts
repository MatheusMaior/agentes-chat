import { expect, test } from "bun:test";
import { dnsHost, zoneFile } from "../src/lib/dns-hosts";

test("the name servers say who manages a domain, or nobody does", () => {
  const named = (...servers: string[]) => dnsHost(servers)?.name ?? null;
  expect(named("ada.ns.cloudflare.com", "bob.ns.cloudflare.com.")).toBe("Cloudflare");
  expect(named("NS-1.AWSDNS-01.org", "ns-2.awsdns-02.co.uk")).toBe("Amazon Route 53");
  expect(named("ns01.domaincontrol.com")).toBe("GoDaddy");
  expect(named("ns1-04.azure-dns.com", "ns2-04.azure-dns.net")).toBe("Azure DNS");
  // Two hosts at once, one nobody knows, one that serves several, and a name that only holds another.
  expect(named("ada.ns.cloudflare.com", "ns01.domaincontrol.com")).toBeNull();
  expect(named("ada.ns.cloudflare.com", "ns1.example.net")).toBeNull();
  expect(named("ns-cloud-a1.googledomains.com")).toBeNull();
  expect(named("ns.cloudflare.com.example.net")).toBeNull();
  expect(named("ns1.myname.com")).toBeNull();
  expect([dnsHost(null), dnsHost(undefined), dnsHost([])]).toEqual([null, null, null]);
});

test("a zone's name in a host's address is only a name", () => {
  expect(dnsHost(["ns01.domaincontrol.com"])?.url("a&b=c/../x")).not.toMatch(/a&b|\/\.\.\//);
});

test("a zone file has whole names, and a long value in pieces a server takes", () => {
  const key = `v=DKIM1; k=rsa; p=${"A".repeat(400)}`;
  const file = zoneFile([
    { type: "TXT", name: "ms1._domainkey.agents.example.org", value: key, priority: null },
    { type: "MX", name: "agents.example.org", value: "inbound.example.net", priority: 10 },
    { type: "TXT", name: "agents.example.org", value: 'a "b" \\c', priority: null },
  ]);
  const [long = "", mx, odd] = file.split("\n");
  const pieces = [...long.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? "");
  expect(long.startsWith("ms1._domainkey.agents.example.org.\t")).toBe(true);
  expect(pieces.every((p) => p.length <= 255)).toBe(true);
  expect(pieces.join("")).toBe(key);
  expect(mx).toBe("agents.example.org.\t3600\tIN\tMX\t10 inbound.example.net.");
  expect(odd).toEndWith('\t"a \\"b\\" \\\\c"');
  expect(file.endsWith("\n")).toBe(true);
});
