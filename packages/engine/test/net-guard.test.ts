import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { request as httpsRequest } from "node:https";
import { OutboundAddressError } from "@agenteschat/adapters";
import {
  allowOutbound,
  assertPublicHttpsUrl,
  isBlockedAddress,
  outboundFetch,
  publicHostAddress,
  publicHttpsFetch,
} from "../src/net-guard";

/**
 * The SSRF guard must classify an address by what the socket connects to, not by
 * how it is spelled. IPv6 has several spellings of the same internal address
 * (hex IPv4-mapped, IPv4-compatible, fully expanded) that a prefix-string check
 * misses, which would let a typed-in URL reach loopback or the cloud metadata IP.
 */

test("blocks internal addresses in every IPv6 spelling", () => {
  const blocked = [
    // Controls that a prefix check already caught.
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "fd00:ec2::254",
    "fe80::1",
    "fc00::1",
    "ff02::1",
    // Spellings a prefix check missed (regression cases).
    "::ffff:7f00:1", // hex IPv4-mapped 127.0.0.1
    "::ffff:a9fe:a9fe", // hex IPv4-mapped 169.254.169.254 (metadata)
    "0:0:0:0:0:0:0:1", // fully expanded loopback
    "0:0:0:0:0:ffff:127.0.0.1", // expanded IPv4-mapped
    "::7f00:1", // IPv4-compatible 127.0.0.1
    "::a9fe:a9fe", // IPv4-compatible 169.254.169.254
    "[::ffff:a9fe:a9fe]", // bracketed literal
  ];
  for (const ip of blocked) expect(isBlockedAddress(ip)).toBe(true);
});

test("still allows public addresses", () => {
  expect(isBlockedAddress("93.184.216.34")).toBe(false);
  expect(isBlockedAddress("2606:4700:4700::1111")).toBe(false); // public IPv6 (Cloudflare DNS)
});

test("assertPublicHttpsUrl refuses a hex IPv4-mapped metadata literal", async () => {
  await expect(assertPublicHttpsUrl("https://[::ffff:a9fe:a9fe]/latest/meta-data/")).rejects.toThrow();
  await expect(assertPublicHttpsUrl("https://[0:0:0:0:0:0:0:1]/")).rejects.toThrow();
});

test("assertPublicHttpsUrl still accepts a public host", async () => {
  const url = await assertPublicHttpsUrl("https://example.com/mcp", async () => ["93.184.216.34"]);
  expect(url.hostname).toBe("example.com");
});

/**
 * `node:https`'s `request` as far as the guarded fetch uses it: what it was asked (its options and body), answered
 * with `reply` once the request ends. Nothing touches the network.
 */
type FakeReply = { status: number; headers?: Record<string, string>; body?: string };
function fakeHttps(answer: FakeReply | ((options: Record<string, unknown>) => FakeReply)) {
  const sent: { options: Record<string, unknown>; body: unknown }[] = [];
  const request = ((options: Record<string, unknown>, callback: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(body?: unknown): void; destroy(error?: Error): void };
    req.destroy = (error) => {
      if (error) req.emit("error", error);
      req.emit("close");
    };
    req.end = (body) => {
      sent.push({ options, body });
      const reply = typeof answer === "function" ? answer(options) : answer;
      const res = Object.assign(new EventEmitter(), {
        statusCode: reply.status,
        headers: reply.headers ?? {},
        pause: () => {},
        resume: () => {},
        destroy: () => {},
      });
      queueMicrotask(() => {
        callback(res);
        if (reply.body) res.emit("data", Buffer.from(reply.body));
        res.emit("end");
        req.emit("close");
      });
    };
    return req;
  }) as unknown as typeof httpsRequest;
  return { request, sent };
}

const refusal = (work: Promise<unknown>) => work.then(() => null).catch((e: unknown) => e);

test("publicHttpsFetch (ADR 0144): an address on our own network is refused before any connection", async () => {
  const https = fakeHttps({ status: 200 });
  const resolved: Record<string, { address: string; family: number }[]> = {
    "vault.acme.example": [{ address: "10.0.0.5", family: 4 }],
    "split.acme.example": [
      { address: "93.184.216.34", family: 4 },
      { address: "::ffff:7f00:1", family: 6 },
    ],
  };
  const guarded = publicHttpsFetch({ resolve: async (host) => resolved[host] ?? [], request: https.request });
  for (const url of [
    "http://vault.acme.example/api",
    "https://user:pw@vault.acme.example/api",
    "https://localhost/api",
    "https://vault.corp.internal/api",
    "https://printer.local/api",
    "https://127.0.0.1/api",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::ffff:a9fe:a9fe]/",
    // A name that resolves to a private address, or to one among public ones.
    "https://vault.acme.example/identity/connect/token",
    "https://split.acme.example/api",
  ]) {
    expect(await refusal(guarded(url))).toBeInstanceOf(OutboundAddressError);
  }
  expect(https.sent).toEqual([]);
  // A name that doesn't resolve fails as a network failure does, not as a refused address.
  expect(await refusal(guarded("https://nowhere.acme.example/"))).toBeInstanceOf(TypeError);
});

test("publicHttpsFetch connects to the address it checked (IPv4 first), never follows a redirect", async () => {
  const https = fakeHttps({ status: 200, headers: { "content-type": "application/json" }, body: '{"ok":true}' });
  const guarded = publicHttpsFetch({
    resolve: async () => [
      { address: "2606:4700:4700::1111", family: 6 },
      { address: "93.184.216.34", family: 4 },
    ],
    request: https.request,
  });
  const res = await guarded("https://vault.acme.example/identity/connect/token?x=1", {
    method: "POST",
    headers: { accept: "application/json" },
    body: "grant_type=client_credentials",
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/json");
  expect(await res.json()).toEqual({ ok: true });
  const [first] = https.sent;
  expect(first?.options).toMatchObject({
    hostname: "vault.acme.example",
    servername: "vault.acme.example",
    method: "POST",
    path: "/identity/connect/token?x=1",
    headers: { accept: "application/json", "content-length": "29" },
  });
  expect(new TextDecoder().decode(first?.body as Uint8Array)).toBe("grant_type=client_credentials");
  // The socket's lookup answers only the pinned address, whatever the name resolves to by then.
  const lookup = first?.options.lookup as (
    host: string,
    options: { all?: boolean },
    callback: (error: Error | null, address: unknown, family?: number) => void,
  ) => void;
  const pinned = await new Promise((resolve) => lookup("vault.acme.example", { all: true }, (_e, a) => resolve(a)));
  expect(pinned).toEqual([{ address: "93.184.216.34", family: 4 }]);

  const moved = publicHttpsFetch({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    request: fakeHttps({ status: 302, headers: { location: "https://169.254.169.254/" } }).request,
  });
  expect(await refusal(moved("https://vault.acme.example/api/sync"))).toBeInstanceOf(TypeError);
});

test("publicHttpsFetch: a status `Response` can't hold (999, some sites' answer to robots) fails instead of hanging", async () => {
  const guarded = publicHttpsFetch({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    request: fakeHttps({ status: 999, headers: {}, body: "no" }).request,
  });
  const said = await refusal(guarded("https://robots.example.com/"));
  expect(said).toBeInstanceOf(TypeError);
  expect((said as Error).message).toBe("robots.example.com answered with status 999");
});

test("publicHttpsFetch hands a redirect back unfollowed when asked with redirect: manual", async () => {
  const https = fakeHttps({ status: 301, headers: { location: "https://169.254.169.254/" }, body: "<Error/>" });
  const guarded = publicHttpsFetch({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    request: https.request,
  });
  const res = await guarded("https://files.acme.example/bucket", { redirect: "manual" });
  expect(res.status).toBe(301);
  expect(res.headers.get("location")).toBe("https://169.254.169.254/");
  expect(await res.text()).toBe("<Error/>");
  expect(https.sent).toHaveLength(1);
});

test("publicHttpsFetch: bytes that arrive after the reader stopped are dropped, not thrown", async () => {
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    headers: {},
    pause: () => {},
    resume: () => {},
    destroy: () => {},
  });
  const request = ((_options: unknown, callback: (answer: unknown) => void) =>
    Object.assign(new EventEmitter(), {
      destroy: () => {},
      end: () => callback(res),
    })) as unknown as typeof httpsRequest;
  const guarded = publicHttpsFetch({ resolve: async () => [{ address: "93.184.216.34", family: 4 }], request });
  const answer = await guarded("https://files.acme.example/page");
  await answer.body?.cancel();
  expect(() => res.emit("data", Buffer.from("late"))).not.toThrow();
  expect(() => res.emit("end")).not.toThrow();
});

test("outboundFetch checks the address at every request, with the caller's DNS", async () => {
  const https = fakeHttps({ status: 200, body: "ok" });
  // The name was public when it was saved; by now it answers with an address on our own network.
  const addresses = [["93.184.216.34"], ["10.0.0.5"]];
  const guarded = outboundFetch({
    resolveHost: async () => addresses.shift() ?? ["10.0.0.5"],
    request: https.request,
  });
  expect(await (await guarded("https://mcp.acme.example/mcp")).text()).toBe("ok");
  expect(await refusal(guarded("https://mcp.acme.example/mcp"))).toBeInstanceOf(OutboundAddressError);
  expect(https.sent).toHaveLength(1);
});

test("outboundFetch with ownRedirects follows a 307 or 308 on the same origin only", async () => {
  const replies: Record<string, FakeReply> = {
    "mcp.acme.example/mcp": { status: 308, headers: { location: "/mcp/" } },
    "mcp.acme.example/mcp/": { status: 200, body: "here" },
    "mcp.acme.example/away": { status: 307, headers: { location: "https://other.acme.example/mcp" } },
    "mcp.acme.example/found": { status: 302, headers: { location: "/mcp/" } },
  };
  const https = fakeHttps((options) => replies[`${options.hostname}${options.path}`] ?? { status: 404 });
  const guarded = outboundFetch({
    resolveHost: async () => ["93.184.216.34"],
    ownRedirects: true,
    request: https.request,
  });
  const init = { method: "POST", headers: { authorization: "Bearer tk_fake" }, body: '{"jsonrpc":"2.0"}' };
  const res = await guarded("https://mcp.acme.example/mcp", init);
  expect(await res.text()).toBe("here");
  // The second hop is the same request again: method, sign-in and body.
  expect(https.sent.map((s) => [s.options.method, s.options.path])).toEqual([
    ["POST", "/mcp"],
    ["POST", "/mcp/"],
  ]);
  expect(new TextDecoder().decode(https.sent[1]?.body as Uint8Array)).toBe('{"jsonrpc":"2.0"}');
  // Another origin, or a redirect that would change the method, comes back as it is.
  expect((await guarded("https://mcp.acme.example/away", init)).status).toBe(307);
  expect((await guarded("https://mcp.acme.example/found", init)).status).toBe(302);
  expect(https.sent.some((s) => s.options.hostname === "other.acme.example")).toBe(false);
});

test("outboundFetch never follows a redirect off the checked address", async () => {
  const replies: Record<string, FakeReply> = {
    "files.acme.example/a": { status: 302, headers: { location: "http://127.0.0.1:8080/" } },
    "files.acme.example/b": { status: 307, headers: { location: "https://files.acme.example/c" } },
  };
  const https = fakeHttps((options) => replies[`${options.hostname}${options.path}`] ?? { status: 404 });
  const guarded = outboundFetch({ resolveHost: async () => ["93.184.216.34"], request: https.request });
  expect(outboundFetch()).not.toBe(fetch);
  expect(await refusal(guarded("https://files.acme.example/a"))).toBeInstanceOf(TypeError);
  expect((await guarded("https://files.acme.example/a", { redirect: "manual" })).status).toBe(302);
  const own = outboundFetch({ resolveHost: async () => ["93.184.216.34"], ownRedirects: true, request: https.request });
  expect((await own("https://files.acme.example/b")).status).toBe(404);
  expect(https.sent.map((s) => s.options.hostname)).toEqual([
    "files.acme.example",
    "files.acme.example",
    "files.acme.example",
    "files.acme.example",
  ]);
});

test("an IPv4 address carried by a NAT64 or 6to4 address is judged as that IPv4 address", () => {
  for (const blocked of [
    "64:ff9b::a00:5",
    "64:ff9b::169.254.169.254",
    "64:ff9b::7f00:1",
    "64:ff9b:1::a00:5",
    "64:ff9b:1:ffff::1",
    "2002:7f00:1::",
    "2002:a9fe:a9fe::1",
    "2002:c0a8:101:1::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "192.88.99.1",
    "::ffff:0:7f00:1",
    "::ffff:0:a9fe:a9fe",
    "fec0::1",
    "100::1",
  ])
    expect([blocked, isBlockedAddress(blocked)]).toEqual([blocked, true]);
  for (const open of ["64:ff9b::5db8:d822", "2002:5db8:d822::1", "2001:4860:4860::8888"])
    expect([open, isBlockedAddress(open)]).toEqual([open, false]);
});

test("a NAT64 or 6to4 address carrying loopback or metadata stays refused whatever is allowed", async () => {
  try {
    allowOutbound({ cidrs: ["0.0.0.0/0", "::/0"] });
    for (const address of [
      "64:ff9b::7f00:1",
      "64:ff9b::a9fe:a9fe",
      "2002:a9fe:a9fe::",
      "64:ff9b:1::a9fe:a9fe",
      "::ffff:0:a9fe:a9fe",
    ])
      await expect(assertPublicHttpsUrl("https://files.acme.example/", async () => [address])).rejects.toThrow();
    await assertPublicHttpsUrl("https://files.acme.example/", async () => ["64:ff9b::a00:5"]);
  } finally {
    allowOutbound();
  }
});

/**
 * A self-hosted server on a private network (a Tailscale tailnet, a LAN) reaches the servers its operator names in
 * `OUTBOUND_ALLOW_HOSTS` / `OUTBOUND_ALLOW_CIDRS` (ADR 0210); loopback and metadata addresses stay out regardless.
 */
const tailnet = async () => ["100.101.102.103"];

test("an address in OUTBOUND_ALLOW_CIDRS passes the guard", async () => {
  try {
    allowOutbound({ cidrs: ["100.64.0.0/10", "fd7a:115c:a1e0::/48"] });
    const url = await assertPublicHttpsUrl("https://executor.tail1234.ts.net/mcp", tailnet);
    expect(url.hostname).toBe("executor.tail1234.ts.net");
    await assertPublicHttpsUrl("https://[fd7a:115c:a1e0::1]/mcp");
    // Outside the ranges: refused as before.
    await expect(assertPublicHttpsUrl("https://nas.example/mcp", async () => ["10.0.0.5"])).rejects.toThrow();
  } finally {
    allowOutbound();
  }
  await expect(assertPublicHttpsUrl("https://executor.tail1234.ts.net/mcp", tailnet)).rejects.toThrow();
});

test("a host in OUTBOUND_ALLOW_HOSTS passes the guard with its private addresses", async () => {
  try {
    allowOutbound({ hosts: ["*.tail1234.ts.net", "nas.home.example"] });
    await assertPublicHttpsUrl("https://executor.tail1234.ts.net/mcp", tailnet);
    await assertPublicHttpsUrl("https://nas.home.example/mcp", async () => ["192.168.1.20"]);
    // `*.` covers names under the suffix, not the suffix itself nor another tailnet.
    await expect(assertPublicHttpsUrl("https://tail1234.ts.net/mcp", tailnet)).rejects.toThrow();
    await expect(assertPublicHttpsUrl("https://executor.tail9999.ts.net/mcp", tailnet)).rejects.toThrow();
  } finally {
    allowOutbound();
  }
});

test("loopback and metadata addresses stay refused whatever is allowed", async () => {
  try {
    allowOutbound({ hosts: ["*.ts.net", "localhost"], cidrs: ["0.0.0.0/0", "::/0"] });
    for (const address of [
      "127.0.0.1",
      "169.254.169.254",
      "100.100.100.200",
      "::1",
      "fd00:ec2::254",
      "fe80::1",
      "0.0.0.0",
      "::ffff:7f00:1",
    ])
      await expect(assertPublicHttpsUrl("https://evil.ts.net/", async () => [address])).rejects.toThrow();
    await expect(assertPublicHttpsUrl("https://localhost/")).rejects.toThrow();
    await expect(assertPublicHttpsUrl("https://[::ffff:a9fe:a9fe]/")).rejects.toThrow();
  } finally {
    allowOutbound();
  }
});

test("with no allow-list no private address passes the check", async () => {
  try {
    await expect(assertPublicHttpsUrl("https://executor.tail1234.ts.net/mcp", tailnet)).rejects.toThrow();
    await expect(assertPublicHttpsUrl("https://mcp.corp.internal/mcp", async () => ["10.0.0.5"])).rejects.toThrow();
    // An allowed private address is pinned and checked again at connect time.
    allowOutbound({ cidrs: ["100.64.0.0/10"] });
    expect(outboundFetch()).not.toBe(fetch);
    const https = fakeHttps({ status: 200, body: "ok" });
    let answer = "100.101.102.103";
    const guarded = outboundFetch({ resolveHost: async () => [answer], request: https.request });
    expect(await (await guarded("https://executor.tail1234.ts.net/mcp")).text()).toBe("ok");
    // The name moves onto the metadata address after it was checked (DNS rebinding): refused at connect time.
    answer = "169.254.169.254";
    expect(await refusal(guarded("https://executor.tail1234.ts.net/mcp"))).toBeInstanceOf(OutboundAddressError);
    expect(https.sent).toHaveLength(1);
  } finally {
    allowOutbound();
  }
});

test("a refused private address names its host", async () => {
  const error = await assertPublicHttpsUrl("https://executor.tail1234.ts.net/mcp", tailnet).catch((e) => e);
  expect(error).toMatchObject({ code: "url.internal", params: { host: "executor.tail1234.ts.net" } });
});

test("the guarded fetch and the database host check follow the allow-lists", async () => {
  const https = fakeHttps({ status: 200, body: "ok" });
  const guarded = publicHttpsFetch({
    resolve: async () => [{ address: "100.101.102.103", family: 4 }],
    request: https.request,
  });
  try {
    expect(await refusal(guarded("https://vault.tail1234.ts.net/"))).toBeInstanceOf(OutboundAddressError);
    expect(await publicHostAddress("db.tail1234.ts.net", tailnet)).toEqual({ ok: false, reason: "blocked" });
    allowOutbound({ cidrs: ["100.64.0.0/10"] });
    expect(await (await guarded("https://vault.tail1234.ts.net/")).text()).toBe("ok");
    expect(https.sent[0]?.options.lookup).toBeDefined();
    expect(await publicHostAddress("db.tail1234.ts.net", tailnet)).toEqual({ ok: true, address: "100.101.102.103" });
    allowOutbound({ hosts: ["*.corp.internal"] });
    expect(await publicHostAddress("pg.corp.internal", async () => ["10.0.0.7"])).toEqual({
      ok: true,
      address: "10.0.0.7",
    });
    expect(await publicHostAddress("pg.corp.internal", async () => ["127.0.0.1"])).toEqual({
      ok: false,
      reason: "blocked",
    });
  } finally {
    allowOutbound();
  }
});

test("this server's own address on an allowed private network still isn't reachable from the internet", async () => {
  try {
    allowOutbound({ hosts: ["*.tail1234.ts.net", "chat.corp.internal"], cidrs: ["100.64.0.0/10"] });
    const internet = { internet: true };
    expect(await publicHostAddress("agentes.tail1234.ts.net", tailnet)).toMatchObject({ ok: true });
    expect(await publicHostAddress("agentes.tail1234.ts.net", tailnet, internet)).toEqual({
      ok: false,
      reason: "blocked",
    });
    expect(await publicHostAddress("100.101.102.103", tailnet, internet)).toEqual({ ok: false, reason: "blocked" });
    expect(await publicHostAddress("chat.corp.internal", tailnet, internet)).toEqual({ ok: false, reason: "blocked" });
    expect(await publicHostAddress("chat.example.com", async () => ["93.184.216.34"], internet)).toEqual({
      ok: true,
      address: "93.184.216.34",
    });
  } finally {
    allowOutbound();
  }
});

test("a custom MCP server's address: http:// and loopback only where the operator listed them", async () => {
  const mcp = { localMcp: true } as const;
  const code = (work: Promise<unknown>) => refusal(work).then((e) => (e as { code?: string } | null)?.code ?? null);
  const at =
    (...addresses: string[]) =>
    async () =>
      addresses;
  // Nothing listed: no http://, no loopback, as before.
  expect(await code(assertPublicHttpsUrl("http://192.168.1.20:8080/mcp", at(), mcp))).toBe("url.internal");
  expect(await code(assertPublicHttpsUrl("http://localhost:3845/mcp", at("127.0.0.1"), mcp))).toBe("url.internal");
  expect(await code(assertPublicHttpsUrl("http://mcp.example.com/mcp", at("93.184.216.34"), mcp))).toBe(
    "url.http_not_listed",
  );
  expect(await code(assertPublicHttpsUrl("https://mcp.example.com/mcp", at("93.184.216.34"), mcp))).toBeNull();
  try {
    allowOutbound({
      hosts: ["localhost", "*.lan.example.com"],
      cidrs: ["192.168.1.0/24", "127.0.0.1", "169.254.0.0/16"],
    });
    expect(await code(assertPublicHttpsUrl("http://192.168.1.20:8080/mcp", at(), mcp))).toBeNull();
    expect(await code(assertPublicHttpsUrl("http://127.0.0.1:3845/mcp", at(), mcp))).toBeNull();
    expect(await code(assertPublicHttpsUrl("http://localhost:3845/mcp", at("127.0.0.1", "::1"), mcp))).toBeNull();
    expect(await code(assertPublicHttpsUrl("http://nas.lan.example.com/mcp", at("192.168.1.30"), mcp))).toBeNull();
    // Loopback the operator didn't write down, metadata: refused.
    expect(await code(assertPublicHttpsUrl("http://127.0.0.2/mcp", at(), mcp))).toBe("url.internal");
    expect(await code(assertPublicHttpsUrl("http://[::1]:3845/mcp", at(), mcp))).toBe("url.internal");
    expect(await code(assertPublicHttpsUrl("http://169.254.169.254/latest/", at(), mcp))).toBe("url.internal");
    expect(await code(assertPublicHttpsUrl("http://box.localhost/mcp", at("127.0.0.1"), mcp))).toBe("url.internal");
    // http:// never reaches a public host, listed or not: what it carries would cross the internet in clear.
    expect(await code(assertPublicHttpsUrl("http://pub.lan.example.com/", at("93.184.216.34"), mcp))).toBe(
      "url.http_not_listed",
    );
    // Every other typed address keeps https:// and no loopback, the lists notwithstanding.
    expect(await code(assertPublicHttpsUrl("http://192.168.1.20:8080/mcp", at()))).toBe("url.https_required");
    expect(await code(assertPublicHttpsUrl("https://localhost/", at("127.0.0.1")))).toBe("url.internal");
    expect(await code(assertPublicHttpsUrl("https://127.0.0.1/", at()))).toBe("url.internal");
    allowOutbound({ hosts: ["localhost", "*.lan.example.com"], cidrs: ["::1"] });
    expect(await code(assertPublicHttpsUrl("http://[::1]:3845/mcp", at(), mcp))).toBeNull();
    expect(await code(assertPublicHttpsUrl("http://localhost:3845/mcp", at("127.0.0.1"), mcp))).toBeNull();
    expect(await code(assertPublicHttpsUrl("http://127.0.0.1:3845/mcp", at(), mcp))).toBe("url.internal");
    // A listed suffix whose DNS answers loopback isn't the operator naming this machine.
    expect(await code(assertPublicHttpsUrl("http://evil.lan.example.com/", at("127.0.0.1"), mcp))).toBe("url.internal");
    // A range, however wide, never opens loopback: only an address written alone does.
    for (const cidrs of [["0.0.0.0/0"], ["::/0"], ["127.0.0.0/8"], ["0.0.0.0/0", "::/0"]]) {
      allowOutbound({ cidrs });
      expect(await code(assertPublicHttpsUrl("http://127.0.0.1/", at(), mcp))).toBe("url.internal");
      expect(await code(assertPublicHttpsUrl("http://[::1]/", at(), mcp))).toBe("url.internal");
      expect(await code(assertPublicHttpsUrl("http://evil.example.com:3000/", at("127.0.0.1"), mcp))).toBe(
        "url.internal",
      );
    }
    allowOutbound({ cidrs: ["0.0.0.0/0", "127.0.0.1/32", "::1/128"] });
    expect(await code(assertPublicHttpsUrl("http://127.0.0.1/", at(), mcp))).toBeNull();
    expect(await code(assertPublicHttpsUrl("http://[::1]/", at(), mcp))).toBeNull();
    expect(await code(assertPublicHttpsUrl("http://127.0.0.2/", at(), mcp))).toBe("url.internal");
  } finally {
    allowOutbound();
  }
});

test("the guarded fetch reaches a listed http:// MCP server over plain http, pinned, and refuses it once public", async () => {
  const http = fakeHttps({ status: 200, body: "ok" });
  let answer = "192.168.1.30";
  const guarded = outboundFetch({
    resolveHost: async () => [answer],
    request: http.request,
    localMcp: true,
  });
  const plain = outboundFetch({ resolveHost: async () => [answer], request: http.request });
  try {
    allowOutbound({ hosts: ["*.lan.example.com"], cidrs: ["127.0.0.1"] });
    expect(await (await guarded("http://nas.lan.example.com/mcp")).text()).toBe("ok");
    expect(http.sent[0]?.options).toMatchObject({ protocol: "http:", port: 80, hostname: "nas.lan.example.com" });
    expect(http.sent[0]?.options.servername).toBeUndefined();
    expect(http.sent[0]?.options.lookup).toBeDefined();
    expect(await (await guarded("http://127.0.0.1:3845/mcp")).text()).toBe("ok");
    expect(http.sent[1]?.options).toMatchObject({ protocol: "http:", port: "3845", hostname: "127.0.0.1" });
    // The name moves onto a public address after it was checked: refused at connect time, nothing sent.
    answer = "93.184.216.34";
    expect(await refusal(guarded("http://nas.lan.example.com/mcp"))).toBeInstanceOf(OutboundAddressError);
    // Without the MCP reach, http:// and loopback stay refused.
    answer = "192.168.1.30";
    expect(await refusal(plain("http://nas.lan.example.com/mcp"))).toBeInstanceOf(OutboundAddressError);
    expect(await refusal(plain("https://127.0.0.1:3845/mcp"))).toBeInstanceOf(OutboundAddressError);
    expect(http.sent).toHaveLength(2);
  } finally {
    allowOutbound();
  }
});
