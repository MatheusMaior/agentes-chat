import { expect, test } from "bun:test";
import type { BrowserCommand, BrowserOffer } from "@agenteschat/adapters/browser-device";
import {
  allowedSite,
  appAddress,
  appServer,
  connectingPage,
  FOLLOW_MS,
  followedSite,
  type Profile,
  pairingIssue,
  pairingPage,
  parsePairing,
  permissionPattern,
  reviewReason,
  serverAddress,
  siteAccess,
  suggestedPairing,
  validOffer,
} from "../src/protocol";

const server = "https://app.example.com";
const code = `acbp_${"A".repeat(32)}`;

test("only the app's two-part pairing text can select the server", () => {
  for (const address of [
    server,
    "https://workspace.example.com:4040",
    "http://localhost:3010",
    "http://127.0.0.1:3444",
  ]) {
    expect(parsePairing(`  ${address}/\n${code}  `)).toEqual({ server: address, code });
  }
  for (const address of [
    "http://example.com",
    "http://localhost.example.com",
    "http://10.0.0.1",
    "http://[::1]",
    "file:///etc",
    "https://*",
    "https://*.example.com",
    "https://one.example.com@two.example.com",
    "https://example.com/#",
    "https://example.com?next=other",
    "https://example.com/subpath",
    "chrome://extensions",
  ])
    expect(parsePairing(`${address} ${code}`)).toBeNull();
  for (const input of [
    "",
    server,
    code,
    `${server} ${code} more`,
    `${server} ${code}-`,
    `${server} acbd_${"x".repeat(43)}`,
  ])
    expect(parsePairing(input)).toBeNull();
});

test("a server is what a person types or pastes, and only its address is kept", () => {
  for (const [text, address] of [
    ["app.example.com", server],
    [" https://app.example.com/ ", server],
    [`${server}/org/example/settings/devices?tab=one#two`, server],
    ["app.example.com:8443/org", `${server}:8443`],
    ["localhost:3010", "http://localhost:3010"],
    ["127.0.0.1:4310/org/one", "http://127.0.0.1:4310"],
    // The other links the app hands out name the server too. Their secrets are dropped.
    [`${server}/desktop/handover#token=one`, server],
    [`agenteschat://connect?server=${encodeURIComponent(server)}&token=one`, server],
  ] as const)
    expect(serverAddress(text)).toBe(address);
  for (const text of [
    "",
    "mycompany",
    "ABCD-EFGH",
    code,
    `${server} ${code}`,
    "http://192.0.2.10:3000",
    "https://one@app.example.com",
    "agenteschat://connect",
    "javascript:alert(1)",
  ])
    expect(serverAddress(text)).toBeNull();
});

test("a person already in the app connects to that server with nothing to type", () => {
  const org = "0197f0a2-5b1c-7c3e-9a10-2f4b6c8d0e12";
  expect(appServer(`${server}/org/${org}/c/general`)).toBe(server);
  for (const url of [undefined, server, `${server}/org/acme`, `http://app.example.com/org/${org}`])
    expect(appServer(url)).toBeNull();
});

test("the pages that connect a browser are told from the rest of the app's, and from other sites", () => {
  const settings = `${server}/org/one/settings/devices`;
  for (const url of [settings, `${settings}/browser-setup`, `${server}/org/one/settings/download`]) {
    expect(pairingPage(url)?.origin).toBe(server);
    expect(connectingPage(url)).toBe(url.endsWith("browser-setup"));
  }
  expect(connectingPage(`${server}/connect/browser`)).toBe(true);
  for (const url of [undefined, "chrome://extensions", server, `${server}/org/one/c/general`, `${settings}/m-1`])
    expect([pairingPage(url), connectingPage(url)]).toEqual([null, false]);
});

test("what is no server and no code says why", () => {
  for (const signIn of ["ABCD-EFGH", " abcd 2345 ", "ABCD2345"]) expect(pairingIssue(signIn)).toBe("signIn");
  for (const plain of [`http://192.0.2.10:3000 ${code}`, "http://192.0.2.10:3000", "http://chat.example.com/org/one"])
    expect(pairingIssue(plain)).toBe("https");
  for (const other of [code, `${server} ${code}x`, `${server}/path ${code}`, "hello"])
    expect(pairingIssue(other)).toBe("code");
});

test("the app opens where its owner is signed in", () => {
  const orgId = "0197f0a2-5b1c-7c3e-9a10-2f4b6c8d0e12";
  const agent = "0197f0a2-6d2e-7f41-8b20-3a5c7d9e1f34";
  expect(appAddress(server, { orgId }, agent)).toBe(`${server}/org/${orgId}/dm/agent/${agent}`);
  expect(appAddress(server, { orgId })).toBe(`${server}/org/${orgId}/settings/devices`);
  // The page takes the whole link from its fragment, decoded once.
  const link = (address: string) => {
    const url = new URL(address);
    expect(`${url.origin}${url.pathname}`).toBe(`${server}/desktop/back`);
    return new URL(decodeURIComponent(url.hash.slice(1)));
  };
  const chat = link(appAddress(server, { orgId, desktopApp: true }, agent));
  expect(chat.href).toStartWith("agenteschat://desktop/signed-in?");
  expect(Object.fromEntries(chat.searchParams)).toEqual({ server, org: orgId, agent });
  const devices = link(appAddress(server, { orgId, desktopApp: true }));
  expect(Object.fromEntries(devices.searchParams)).toEqual({ server, org: orgId });
});

test("the in-page suggestion can only connect back to the page's own origin", () => {
  const app = `${server}/org/example/settings/devices`;
  expect(suggestedPairing(app, `${server} ${code}`)).toEqual({ server, code });
  expect(suggestedPairing(`${server}/connect/browser`, `${server} ${code}`)).toEqual({ server, code });
  for (const url of [
    undefined,
    server,
    `${app}/other`,
    app.replace("app.", "other."),
    app.replace("example", "example/more"),
  ]) {
    expect(suggestedPairing(url, `${server} ${code}`)).toBeNull();
  }
  expect(suggestedPairing(app, `${server}:8080 ${code}`)).toBeNull();
  expect(suggestedPairing(app, `https://example.com ${code}`)).toBeNull();
  expect(suggestedPairing(app, "not a pairing code")).toBeNull();
});

test("native patterns never ask for a wildcard host and the document check includes the port", () => {
  expect(permissionPattern("https://files.example.com:8090/path?a=1")).toBe("https://files.example.com/*");
  expect(permissionPattern("http://127.0.0.1:5010")).toBe("http://127.0.0.1/*");
  for (const value of ["https://*/", "http://%2a.example.com", "chrome-extension://id/file", "javascript:void(0)"])
    expect(() => permissionPattern(value)).toThrow("access");
  expect(allowedSite("https://files.example.com:8090/home", server, ["*.example.com"])?.origin).toBe(
    "https://files.example.com:8090",
  );
  expect(allowedSite("https://files.example.com:8090/home", server, ["example.com"])).toBeNull();
  for (const value of [
    undefined,
    "",
    server,
    `${server}/org/one`,
    "https://chromewebstore.google.com/detail/id",
    "https://microsoftedge.microsoft.com/addons",
    "http://name:pass@example.com",
    "about:blank",
    "chrome://settings",
  ])
    expect(allowedSite(value, server)).toBeNull();
});

const profile: Profile = {
  id: "mine",
  name: "Browser",
  workspace: "Acme",
  orgId: "here",
  paused: false,
  agents: [{ id: "dev", name: "Dev" }],
};
const read: BrowserCommand = { action: "read", tab: "shared" };
const offer: BrowserOffer = {
  id: "one",
  agentId: "dev",
  agentName: "Dev",
  domains: null,
  expiresAt: Date.now() + 90000,
  command: read,
};

test("only a current offer to the chosen agent on an unpaused browser is actionable", () => {
  expect(validOffer(offer, profile)).toEqual(read);
  expect(validOffer(offer, { ...profile, paused: true })).toBeNull();
  expect(validOffer(offer, { ...profile, agents: [] })).toBeNull();
  for (const invalid of [
    { agentId: "other" },
    { expiresAt: Date.now() - 1 },
    { expiresAt: Infinity },
    { domains: "*" },
    { domains: [42] },
    { command: { action: "execute", tab: "shared" } },
    { command: { action: "navigate", url: "file:///etc", tab: "shared" } },
  ])
    expect(validOffer({ ...offer, ...invalid } as BrowserOffer, profile)).toBeNull();
});

const shared = [{ handle: "one", tabId: 1, origin: "https://example.com", title: "Home", agentId: "dev" }];

test("sharing once covers the whole ordinary task, including the screenshot and closing a tab", () => {
  const target = { tab: "one", ref: "row" };
  const steps: BrowserCommand[] = [
    { action: "tabs" },
    read,
    { action: "scroll", tab: "one", pixels: 100 },
    { action: "focus", tab: "one" },
    { action: "screenshot", tab: "one" },
    { action: "click", ...target },
    { action: "fill", ...target, text: "Pay the invoice" },
    { action: "select", ...target, text: "One" },
    { action: "press", ...target, key: "Enter" },
    { action: "close", tab: "one" },
  ];
  for (const step of steps) expect(reviewReason(step)).toBeUndefined();
});

test("the agent opens and leaves sites on its own while the browser lets the extension in", () => {
  const go = { action: "navigate", tab: "one", url: "https://example.com/path" } as const;
  const open = { action: "open", url: go.url } as const;
  // Its own tab, within its origin, needs no site grant from the browser.
  expect(siteAccess(go, "dev", shared, false)).toBe("tab");
  expect(reviewReason(go, undefined, "tab")).toBeUndefined();
  // Anywhere else the agent decides: a new tab, another origin, another agent, a site nobody shared.
  for (const url of ["https://example.com:8443", "https://other.example.com", "http://example.com"])
    expect(siteAccess({ ...go, url }, "dev", shared, true)).toBe("site");
  expect(siteAccess(open, "dev", shared, true)).toBe("site");
  expect(siteAccess(open, "other", shared, true)).toBe("site");
  expect(siteAccess(open, "dev", [], true)).toBe("site");
  expect(siteAccess(go, "other", shared, true)).toBe("site");
  expect(reviewReason(open, undefined, "site")).toBeUndefined();
  // The person kept the site from the extension in the browser's settings: their gesture grants that one site.
  for (const url of ["https://example.com:8443", "https://other.example.com", "http://example.com"])
    expect(siteAccess({ ...go, url }, "dev", shared, false)).toBe("ask");
  expect(siteAccess(open, "dev", shared, false)).toBe("ask");
  expect(siteAccess(go, "other", shared, false)).toBe("ask");
  expect(reviewReason(go, undefined, "ask")).toBe("site");
  expect(reviewReason(go)).toBe("site");
});

test("a tab's grant follows the agent's own action to another listed site, for a short while only", () => {
  const now = 1_000_000;
  const follow = { until: now + FOLLOW_MS, domains: ["*.example.com"] };
  expect(followedSite("https://docs.example.com/guide", server, follow, now)?.origin).toBe("https://docs.example.com");
  expect(followedSite("https://docs.example.com/guide", server, follow, now + FOLLOW_MS)?.origin).toBe(
    "https://docs.example.com",
  );
  expect(followedSite("https://docs.example.com/guide", server, follow, now + FOLLOW_MS + 1)).toBeNull();
  expect(followedSite("https://docs.example.com/guide", server, undefined, now)).toBeNull();
  expect(followedSite("https://example.org/", server, follow, now)).toBeNull();
  const anywhere = { until: now + 1, domains: null };
  expect(followedSite("https://shop.example.net/cart", server, anywhere, now)?.host).toBe("shop.example.net");
  for (const url of [
    undefined,
    server,
    `${server}/org/one`,
    "https://chromewebstore.google.com/detail/id",
    "http://name:pass@example.com",
    "chrome://settings",
    "about:blank",
  ])
    expect(followedSite(url, server, anywhere, now)).toBeNull();
});

test("model signals can add a review and never suppress local evidence", () => {
  const click = { action: "click", tab: "one", ref: "go" } as const;
  expect(reviewReason({ ...click, risk: "access" })).toBe("access");
  expect(reviewReason({ ...click, risk: "access" }, "payment")).toBe("payment");
  expect(reviewReason({ action: "open", url: "https://example.com", risk: "disclosure" }, undefined, "site")).toBe(
    "disclosure",
  );
  // A link or form the grant can't follow, because the browser keeps the extension from its site.
  expect(reviewReason(click, undefined, undefined, "https://elsewhere.example/")).toBe("disclosure");
  // One the grant follows is the agent's own step.
  expect(reviewReason(click)).toBeUndefined();
});
