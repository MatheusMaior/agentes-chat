import { describe, expect, test } from "bun:test";
import { APP_PAGES, appPagePath } from "@agenteschat/client/lib/app-pages";
import { APP_LINK_PATHS, APP_LINK_WEB_QUERIES } from "../../../server/src/app-links";
import { APP_LINK_PATTERNS } from "../../app.config";
import {
  appLinkFromUrl,
  linkWorkspace,
  ownLinkHref,
  resolveLink,
  SETTINGS_SCREENS,
  WEB_ONLY_QUERIES,
} from "../../src/features/links/app-links";
import { rememberLink, takeLink } from "../../src/features/links/pending";

const W = "https://app.agentes.chat";
const O = "org-1";
/** The `/link` an address opens, as its parameters. */
const linkOf = (url: string) => {
  const link = appLinkFromUrl(url);
  if (!link || !("href" in link) || !link.href.startsWith("/link?")) return link;
  const { web, ...params } = Object.fromEntries(
    link.href
      .slice("/link?".length)
      .split("&")
      .map((pair) => pair.split("=").map(decodeURIComponent)),
  );
  expect(web).toBe(url.slice(W.length));
  return params;
};

describe("web addresses → the app's screens", () => {
  test("a conversation at a message, a DM, a thread, in their workspace", () => {
    expect(linkOf(`${W}/org/${O}/c/c1?m=m1`)).toEqual({ org: O, to: "/chat/c1?m=m1" });
    expect(linkOf(`${W}/org/${O}/c/c1`)).toEqual({ org: O, to: "/chat/c1" });
    expect(linkOf(`${W}/org/${O}/dm/agent/a1?m=m2`)).toEqual({ org: O, agent: "a1", m: "m2" });
    expect(linkOf(`${W}/org/${O}/dm/person/u1`)).toEqual({ org: O, person: "u1" });
    expect(linkOf(`${W}/org/${O}/threads/t1?m=m3`)).toEqual({ org: O, thread: "t1", m: "m3" });
    expect(linkOf(`${W}/org/${O}/threads?open=t2`)).toEqual({ org: O, thread: "t2" });
  });

  test("a file's link (the share dialog's Copiar link) opens the file itself, at its version when named", () => {
    const to = (path: string) => (linkOf(`${W}/org/${O}${path}`) as { to?: string }).to;
    expect(to("/drive?artifact=a1")).toBe("/file/a1");
    expect(to("/drive?artifact=a1&v=3")).toBe("/file/a1?v=3");
    expect(to("/drive?artifact=a1&v=x")).toBe("/file/a1");
    expect(to("/drive?artifact=..%2Fsettings")).toBe("/drive");
    // A live file's own page (ADR 0196): the file, which opens on its kind's screen.
    expect(to("/drive/f1")).toBe("/file/f1");
    expect(to("/drive/f1?sheet=s1")).toBe("/file/f1");
  });

  test("a conversation with a thread in its panel opens that thread's screen, at its message", () => {
    expect(linkOf(`${W}/org/${O}/c/c1?thread=t1&reply=true`)).toEqual({ org: O, thread: "t1" });
    expect(linkOf(`${W}/org/${O}/c/c1?thread=t1&tm=m1`)).toEqual({ org: O, thread: "t1", m: "m1" });
    expect(linkOf(`${W}/org/${O}/dm/agent/a1?thread=t1`)).toEqual({ org: O, thread: "t1" });
    expect(linkOf(`${W}/org/${O}/dm/person/u1?thread=t1`)).toEqual({ org: O, thread: "t1" });
  });

  test("the workspace's other pages the app has", () => {
    const to = (path: string) => (linkOf(`${W}/org/${O}${path}`) as { to?: string }).to;
    expect(to("")).toBe("/");
    expect(to("/home")).toBe("/");
    expect(to("/threads")).toBe("/conversations/threads");
    expect(to("/agents/a1")).toBe("/agent/a1");
    expect(to("/agents/a1?tab=usage")).toBe("/agent-usage/a1");
    expect(to("/agents/a1?tab=email")).toBe("/agent-email/a1");
    expect(to("/agents/a1?tab=email&mail=th1")).toBe("/agent-email-thread/a1?thread=th1");
    expect(to("/agents/a1?tab=email&mail=th1&folder=spam")).toBe("/agent-email-thread/a1?thread=th1&folder=spam");
    expect(to("/agents/a1?tab=email&mail=th1&folder=x%26y")).toBe("/agent-email-thread/a1?thread=th1");
    expect(to("/agents/a1/memory")).toBe("/memory?agent=a1");
    expect(to("/agents/new")).toBe("/new-agent");
    expect(to("/approvals?open=ap1")).toBe("/approval/ap1");
    expect(to("/approvals")).toBe("/activity");
    expect(to("/notifications")).toBe("/activity");
    expect(linkOf(`${W}/org/${O}/notifications?open=n1`)).toEqual({ org: O, notification: "n1" });
    expect(to("/issues")).toBe("/issues");
    expect(to("/issues/131")).toBe("/issues/131");
    expect(to("/issues?open=7")).toBe("/issues/7");
    expect(to("/routines?open=r1")).toBe("/routines/r1");
    expect(to("/routines")).toBe("/routines");
    expect(to("/search")).toBe("/search");
    expect(to("/drive")).toBe("/drive");
    expect(to("/wiki")).toBe("/wiki");
    expect(to("/wiki/onboarding")).toBe("/wiki/onboarding");
    expect(to("/members")).toBe("/me/members");
    expect(to("/settings")).toBe("/settings");
    expect(to("/settings/connectors")).toBe("/connectors");
    expect(to("/settings/members?request=r1&do=approve")).toBe("/join-requests?request=r1");
    expect(to("/settings/members")).toBe("/me/members");
    // IA e uso on the tab the link names, the accounts without one, as on the web, or a person's own chart. A bad id
    // cannot escape the screen.
    expect(to("/settings/keys")).toBe("/ai-accounts");
    expect(to("/settings/usage")).toBe("/ai-accounts");
    expect(to("/settings/usage?tab=accounts")).toBe("/ai-accounts");
    expect(to("/settings/usage?tab=agents")).toBe("/usage?view=agents");
    expect(to("/settings/usage?tab=usage")).toBe("/usage");
    expect(to("/settings/usage?tab=people")).toBe("/usage?view=people");
    expect(to("/settings/usage?person=u-joao")).toBe("/person-usage/u-joao");
    expect(to("/settings/usage?person=..%2Fsettings")).toBe("/ai-accounts");
    // Computadores became Dispositivos: its old addresses land there.
    expect(to("/settings/computers")).toBe("/settings/devices");
    expect(to("/settings/computers/k1")).toBe("/settings/devices/k1");
    expect(to("/settings/devices")).toBe("/settings/devices");
    expect(to("/settings/devices/k1")).toBe("/settings/devices/k1");
    // The web's QR code opens this phone's guide for the computer it plugs into.
    expect(to("/settings/devices/android-setup?machine=k1")).toBe("/settings/devices/android-setup?machine=k1");
    expect(to("/settings/devices/iphone-setup")).toBe("/settings/devices/iphone-setup");
    expect(to("/settings/devices/iphone-setup?computer=k1")).toBe("/settings/devices/iphone-setup?machine=k1");
    expect(to("/settings/account")).toBe("/me/account");
    expect(to("/settings/notifications")).toBe("/me/notifications");
    // Linking an outside app moved to Linked accounts: its old address opens it there too.
    expect(to("/settings/notifications?link=asked")).toBe("/me/linked-accounts?link=asked");
    expect(to("/settings/notifications?link=1")).toBe("/me/linked-accounts?link=1");
    expect(to("/settings/links")).toBe("/me/linked-accounts");
    expect(to("/settings/links?link=asked")).toBe("/me/linked-accounts?link=asked");
    expect(to("/settings/links?surface=social&result=denied")).toBe("/me/linked-accounts?surface=social&result=denied");
    expect(to("/settings/links?surface=social&result=bogus")).toBe("/me/linked-accounts?surface=social");
    expect(to("/settings/approvals")).toBe("/me/approvals");
    expect(to("/settings/right_hand")).toBe("/settings/right-hand");
    expect(to("/settings/roles")).toBe("/settings/roles");
    // Agents and access, and the web's dialog of one agent: that agent's own screen here.
    expect(to("/settings/access")).toBe("/settings/access");
    expect(to("/settings/access?agent=a1")).toBe("/settings/access/a1");
    expect(to("/settings/access?agent=..%2Froles")).toBe("/settings/access");
    expect(to("/settings/vault")).toBe("/settings/vault");
    expect(to("/settings/about")).toBe("/me/about");
    expect(to("/task-manager")).toBe("/task-manager");
    expect(to("/task-manager?task=r1")).toBe("/task-manager/r1");
  });

  test("old improvements links, inbox links and cards all lead to the same filter", () => {
    const history = "/activity?filter=proposals";
    expect(APP_PAGES.proposals.phone).toBe(history);
    expect(APP_PAGES.proposals.web).toBe("/notifications?filter=proposals");
    for (const path of ["/proposals", "/proposals?agent=a1", APP_PAGES.proposals.web]) {
      const url = `${W}/org/${O}${path}`;
      expect(linkOf(url)).toEqual({ org: O, to: history });
      expect(appLinkFromUrl(url, O)).toEqual({ href: history });
    }
    expect(linkOf(`${W}/org/${O}/notifications?filter=proposals&open=n1`)).toEqual({ org: O, notification: "n1" });
  });

  test("an Abrir card opens the app's own screen wherever the app has the page, the website only where it hasn't", () => {
    const ids = { agentId: "a1", channelId: "c1" };
    for (const [id, page] of Object.entries(APP_PAGES)) {
      const link = appLinkFromUrl(`${W}/org/${O}${appPagePath(page.web, ids)}`);
      expect([id, page.phone !== null]).toEqual([id, link !== null && "href" in link]);
    }
  });

  test("a link in a message to a page of this server opens the app's screen; any other site stays a web page", () => {
    expect(ownLinkHref(`${W}/org/${O}/settings/roles`, W)).toBe(
      `/link?org=${O}&web=${encodeURIComponent(`/org/${O}/settings/roles`)}&to=${encodeURIComponent("/settings/roles")}`,
    );
    expect(ownLinkHref(`${W}/org/${O}/routines?open=r1`, `${W}/`)).toContain(
      `to=${encodeURIComponent("/routines/r1")}`,
    );
    expect(ownLinkHref(`${W}/org/${O}/settings/billing`, W)).toBeNull();
    expect(ownLinkHref(`https://example.com/org/${O}/settings/roles`, W)).toBeNull();
    expect(ownLinkHref("not a link", W)).toBeNull();
  });

  test("invitations, password resets and sign-ups keep their own paths", () => {
    expect(appLinkFromUrl(`${W}/invite/tok-1`)).toEqual({ href: "/invite/tok-1" });
    expect(appLinkFromUrl(`${W}/reset-password?token=abc`)).toEqual({ href: "/reset-password?token=abc" });
    expect(appLinkFromUrl(`${W}/signup?email=a%40b.c&access=x`)).toEqual({ href: "/signup?email=a%40b.c&access=x" });
  });

  test("back from a surface's own sign-in page: its sheet in Linked accounts, on what happened there", () => {
    expect(appLinkFromUrl(`${W}/surface-link?surface=social&result=pending`)).toEqual({
      href: "/me/linked-accounts?surface=social&result=pending",
    });
    expect(appLinkFromUrl(`${W}/surface-link?surface=social`)).toEqual({ href: "/me/linked-accounts?surface=social" });
    // No surface named: Linked accounts alone, no sheet to look for.
    expect(appLinkFromUrl(`${W}/surface-link?surface=&result=denied`)).toEqual({ href: "/me/linked-accounts" });
    expect(appLinkFromUrl(`${W}/surface-link`)).toEqual({ href: "/me/linked-accounts" });
  });

  test("pages the app lacks, and odd ids, open the website; the app's own links stay as they are", () => {
    expect(appLinkFromUrl(`${W}/org/${O}/calendar`)).toEqual({ web: `/org/${O}/calendar` });
    expect(appLinkFromUrl(`${W}/org/${O}/settings/billing`)).toEqual({ web: `/org/${O}/settings/billing` });
    // A sign-in's result or an action only the website runs stays the website's.
    for (const path of [
      "/settings/connectors?mail=connected&account=x",
      "/settings/connectors?connected=github",
      "/settings/apps?install=1",
      "/settings/connectors?review=1",
      "/settings/general?delete=1",
    ])
      expect(appLinkFromUrl(`${W}/org/${O}${path}`)).toEqual({ web: `/org/${O}${path}` });
    expect(appLinkFromUrl(`${W}/org/${O}/calendar`)).toEqual({ web: `/org/${O}/calendar` });
    expect(appLinkFromUrl(`${W}/org/${O}/c/..%2F..`)).toEqual({ web: `/org/${O}/c/..%2F..` });
    expect(appLinkFromUrl(`${W}/help/start`)).toEqual({ web: "/help/start" });
    expect(appLinkFromUrl("agenteschat://chat/c1")).toBeNull();
    expect(appLinkFromUrl("/chat/c1")).toBeNull();
  });

  test("every path the server and the Android build list opens a screen (no dead ends), and they are the same", () => {
    expect(APP_LINK_PATTERNS).toEqual(APP_LINK_PATHS);
    // A real address for each pattern (`*` as an id, or what the app reads there).
    const real: Record<string, string> = {
      "/org/*/dm/*": "/org/*/dm/agent/x1",
      "/org/*/issues/*": "/org/*/issues/7",
    };
    const sample = (pattern: string) =>
      `${W}${(real[pattern] ?? pattern).replace("/org/*", `/org/${O}`).replace(/\*/g, "x1")}`;
    for (const pattern of APP_LINK_PATHS) {
      const link = appLinkFromUrl(sample(pattern));
      expect([pattern, link && "href" in link]).toEqual([pattern, true]);
    }
    // Settings sections one by one (billing and voice stay the website's, on Android too), all the app has.
    expect(APP_LINK_PATHS.filter((p) => /^\/org\/\*\/settings\/[a-z_]+$/.test(p)).map((p) => p.split("/")[4])).toEqual(
      Object.keys(SETTINGS_SCREENS),
    );
    expect(APP_LINK_PATHS.some((p) => /settings\/(\*|billing|voice)/.test(p))).toBe(false);
    expect(WEB_ONLY_QUERIES).toEqual(APP_LINK_WEB_QUERIES);
  });
});

describe("the link screen", () => {
  const api = {
    threads: { get: async (_o: string, id: string) => ({ id, channelId: "c9" }) as never },
    dms: { open: async (_o: string, to: object) => ({ channelId: "agentId" in to ? "d-agent" : "d-person" }) },
    notifications: {
      read: async (_o: string, id: string) =>
        ({ id, kind: "mention", source: { channelId: "c2", messageId: "m9" }, actors: [], latest: {} }) as never,
    },
  };

  test("opens the screen a path, a thread, a DM or a notification names", async () => {
    expect(await resolveLink(api, O, { to: "/chat/c1?m=m1" })).toBe("/chat/c1?m=m1");
    expect(await resolveLink(api, O, { to: "//evil.example" })).toBe("/");
    expect(await resolveLink(api, O, { thread: "t1", m: "m1" })).toBe("/chat/c9?thread=t1&m=m1");
    expect(await resolveLink(api, O, { agent: "a1" })).toBe("/chat/d-agent");
    expect(await resolveLink(api, O, { person: "u1", m: "m2" })).toBe("/chat/d-person?m=m2");
    expect(await resolveLink(api, O, { notification: "n1" })).toBe("/chat/c2?m=m9");
    expect(await resolveLink(api, O, {})).toBe("/");
  });

  test("a workspace the person isn't in opens the address on the website, never its ids in the current one", () => {
    expect(linkWorkspace({ org: "o2", web: "/org/o2/c/c1" }, ["o1", "o2"], "o1")).toEqual({ org: "o2" });
    expect(linkWorkspace({}, ["o1"], "o1")).toEqual({ org: "o1" });
    expect(linkWorkspace({ org: "o3", web: "/org/o3/c/c1?m=m1" }, ["o1"], "o1")).toEqual({ web: "/org/o3/c/c1?m=m1" });
    expect(linkWorkspace({ org: "o3", web: "//evil.example" }, ["o1"], "o1")).toEqual({ web: "/" });
  });

  test("a link opened while signed out is taken once", () => {
    rememberLink("/link?org=o&to=%2F");
    expect(takeLink()).toBe("/link?org=o&to=%2F");
    expect(takeLink()).toBeNull();
  });
});
