import { describe, expect, test } from "bun:test";
import { en, resources } from "@agenteschat/i18n";
import { QueryClient } from "@tanstack/react-query";
import i18next from "i18next";
import { keys } from "../src/api/keys";
import { applyUnreadEvent } from "../src/api/queries";
import type { SurfaceLink, SurfaceLinks } from "../src/api/types";
import { ApiError } from "../src/index";
import { errorText } from "../src/lib/errors";
import { outsideQuotesOf, postAuthorUrl } from "../src/lib/reply";
import { type RightHandSentence, rightHandName, rightHandSays } from "../src/lib/right-hand";
import {
  CODE_TTL_MS,
  codeDeadline,
  linkConfirmReady,
  linkDigits,
  newlyLinked,
  surfaceReturnLine,
  surfaceRowOf,
  surfacesOf,
  surfaceViaName,
  surfaceWorkspaceChoice,
  surfaceWorkspacesOf,
} from "../src/lib/surface-links";
import { appVia, surfaceVia } from "../src/lib/via";

const NOW = Date.parse("2026-01-10T12:00:00Z");
const link = (extra: Partial<SurfaceLink> = {}): SurfaceLink => ({
  nudge: { on: true, afterHours: 4, quietFrom: 22, quietTo: 8 },
  id: "l1",
  status: "active",
  display: "+1 555 0100",
  profileName: "Ana",
  orgId: "o1",
  orgName: "Acme",
  createdAt: "2026-01-10T11:00:00Z",
  confirmedAt: "2026-01-10T11:01:00Z",
  expiresAt: null,
  ...extra,
});
const pending = (expiresAt: string) => link({ id: "p1", status: "pending", confirmedAt: null, expiresAt });
const answer = (links: SurfaceLink[], extra: Partial<SurfaceLinks> = {}): SurfaceLinks => ({
  surface: { name: "Example Chat" },
  allowed: true,
  links,
  ...extra,
});

describe("a message that came through the outside chat surface", () => {
  test("reads the server's mark, forwarded or not", () => {
    expect(surfaceVia({ via: { kind: "surface", surface: "example chat", linkId: "l1" } })).toEqual({
      surface: "example chat",
      linkId: "l1",
      forwarded: false,
      url: null,
    });
    expect(surfaceVia({ via: { kind: "surface", surface: "example chat", linkId: "l1", forwarded: true } })).toEqual({
      surface: "example chat",
      linkId: "l1",
      forwarded: true,
      url: null,
    });
  });

  test("keeps the person's own post's address when it is a web one", () => {
    const via = (url: unknown) => surfaceVia({ via: { kind: "surface", surface: "social", linkId: "l1", url } })?.url;
    expect(via("https://social.example.com/walter/status/1001")).toBe("https://social.example.com/walter/status/1001");
    expect(via("javascript:alert(1)")).toBeNull();
    expect(via("http://social.example.com/a/status/1")).toBeNull();
    expect(via(7)).toBeNull();
  });

  test("anything else is no surface mark, and the app reader ignores it", () => {
    expect(surfaceVia(null)).toBeNull();
    expect(surfaceVia({ via: { kind: "app", name: "Claude", brand: "claude" } })).toBeNull();
    expect(surfaceVia({ via: { kind: "surface", surface: " " } })).toBeNull();
    expect(surfaceVia({ via: "surface" })).toBeNull();
    expect(appVia({ via: { kind: "surface", surface: "example chat", linkId: "l1" } })).toBeNull();
  });
});

describe("what the surface row shows", () => {
  test("hidden when the server bridges none, or this account may not link", () => {
    expect(surfaceRowOf(undefined, NOW)).toEqual({ kind: "hidden" });
    expect(surfaceRowOf({ surface: null, allowed: false, links: [] }, NOW)).toEqual({ kind: "hidden" });
    expect(surfaceRowOf(answer([link()], { allowed: false }), NOW)).toEqual({ kind: "hidden" });
  });

  test("none, active, and a pending link waiting on the confirm before the active one", () => {
    expect(surfaceRowOf(answer([]), NOW)).toEqual({ kind: "none", surface: "Example Chat" });
    expect(surfaceRowOf(answer([link()]), NOW)).toMatchObject({ kind: "active", link: { id: "l1" } });
    const waiting = pending("2026-01-10T12:05:00Z");
    expect(surfaceRowOf(answer([link(), waiting]), NOW)).toMatchObject({ kind: "pending", link: { id: "p1" } });
  });

  test("a pending link past its time counts as none", () => {
    const late = pending("2026-01-10T11:59:59Z");
    expect(surfaceRowOf(answer([late]), NOW)).toEqual({ kind: "none", surface: "Example Chat" });
    expect(surfaceRowOf(answer([link(), late]), NOW)).toMatchObject({ kind: "active", link: { id: "l1" } });
  });
});

test("a change to my links, from any device, reads them again", () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.surfaceLinks, answer([]));
  applyUnreadEvent(qc, "org-1", { type: "surface_link.changed", linkId: "l1", status: "active" } as never);
  expect(qc.getQueryState(keys.surfaceLinks)?.isInvalidated).toBe(true);
});

test("every refusal of linking says its cause in the person's words", () => {
  const t = i18next.createInstance();
  void t.init({ lng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
  const lines = {
    "surface.off": en.errors.surface.off,
    "surface.not_allowed": en.errors.surface.notAllowed,
    "surface.no_assistant": en.errors.surface.noAssistant,
    "surface.no_workspace": en.errors.surface.noWorkspace,
    "surface.link_gone": en.errors.surface.linkGone,
    "surface.accounts_full": en.errors.surface.accountsFull,
    "surface.undo_gone": en.errors.surface.undoGone,
    "surface.code_gone": en.errors.surface.codeGone,
  };
  for (const [code, line] of Object.entries(lines)) expect(errorText(t.t, new ApiError(409, code, "x"))).toBe(line);
});

describe("the code's deadline on this device's clock", () => {
  test("the server's time while the clocks agree, else 10 minutes from the answer", () => {
    expect(codeDeadline({ expiresAt: "2026-01-10T12:09:30Z" }, NOW)).toBe(Date.parse("2026-01-10T12:09:30Z"));
    expect(codeDeadline({ expiresAt: "2026-01-10T12:30:00Z" }, NOW)).toBe(NOW + CODE_TTL_MS);
    expect(codeDeadline({ expiresAt: "2026-01-10T11:50:00Z" }, NOW)).toBe(NOW + CODE_TTL_MS);
    expect(codeDeadline({ expiresAt: "not a time" }, NOW)).toBe(NOW + CODE_TTL_MS);
  });
});

test("a link confirmed on another device is one active link more than when the code showed", () => {
  expect(newlyLinked(answer([link()]), ["l1"])).toBeNull();
  expect(newlyLinked(answer([pending("2026-01-10T12:05:00Z")]), [])).toBeNull();
  expect(newlyLinked(answer([link(), link({ id: "l2" })]), ["l1"])?.id).toBe("l2");
  expect(newlyLinked(undefined, [])).toBeNull();
});

test("a via mark's surface name: the server's for that id, whatever it reads, else the id capitalized", () => {
  expect(surfaceViaName("example chat", "Example Chat")).toBe("Example Chat");
  expect(surfaceViaName("social", "\u{1D54F}")).toBe("\u{1D54F}");
  expect(surfaceViaName("otherchat", undefined)).toBe("Otherchat");
  expect(surfaceViaName("otherchat", " ")).toBe("Otherchat");
});

test("the right hand's name, null while the agents load or when there is none", () => {
  expect(rightHandName(undefined)).toBeNull();
  expect(rightHandName([{ builtin: null, name: "Ada" }])).toBeNull();
  expect(
    rightHandName([
      { builtin: null, name: "Ada" },
      { builtin: "right_hand", name: "Iris" },
    ]),
  ).toBe("Iris");
});

test("a sentence names the right hand by its name, else in the generic words, capitalized only at its start", () => {
  const keys: RightHandSentence[] = [
    "surface.link.consent",
    "surface.link.title",
    "surface.link.doneText",
    "surface.row.hint",
    "surface.row.none",
    "surface.row.unlinkText",
    "surface.nudge.hint",
  ];
  const wrong: string[] = [];
  for (const lng of Object.keys(resources)) {
    const i18n = i18next.createInstance();
    void i18n.init({ lng, resources, initAsync: false, interpolation: { escapeValue: false } });
    const t = i18n.t;
    const generic = t("rightHand.label");
    const capitalized = t("rightHand.labelCapitalized");
    for (const key of keys) {
      const named = rightHandSays(t, key, "iris", { surface: "Example Chat" });
      const said = rightHandSays(t, key, null, { surface: "Example Chat" });
      // The brand is always written in lower case, even where it starts a sentence.
      const lowerStart = !said.startsWith("agentes.chat") && said.charAt(0) !== said.charAt(0).toLocaleUpperCase(lng);
      const midCapital = capitalized !== generic && said.indexOf(capitalized, 1) !== -1;
      if (!named.includes("iris") || !said.toLowerCase().includes(generic.toLowerCase()) || lowerStart || midCapital) {
        wrong.push(`${lng} ${key}: ${said}`);
      }
    }
  }
  expect(wrong).toEqual([]);
  const t = i18next.createInstance();
  void t.init({ lng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
  expect(rightHandSays(t.t, "surface.link.title", null, { surface: "Example Chat" })).toBe(
    "Talk to your right hand on Example Chat",
  );
  expect(rightHandSays(t.t, "surface.link.doneText", null)).toBe("Your right hand answers you there from now on.");
});

test("the workspace that answers is offered only where there is another one to pick", () => {
  const two = [{ orgId: "o1" }, { orgId: "o2" }];
  expect(surfaceWorkspaceChoice(link(), [{ orgId: "o1" }])).toBe(false);
  expect(surfaceWorkspaceChoice(link(), two)).toBe(true);
  // The workspace that answered is gone, or no longer one of the person's: the one left is offered.
  expect(surfaceWorkspaceChoice(link({ orgId: null }), [{ orgId: "o1" }])).toBe(true);
  expect(surfaceWorkspaceChoice(link({ orgId: "gone" }), [{ orgId: "o1" }])).toBe(true);
  expect(surfaceWorkspaceChoice(link({ orgId: null }), [])).toBe(false);
});

test("the workspaces offered are the ones the server says can answer; an older server's answer offers every one", () => {
  const orgs = [
    { id: "o1", name: "Acme" },
    { id: "o2", name: "Northwind" },
  ];
  const reachable = [{ orgId: "o1", name: "Acme" }];
  expect(surfaceWorkspacesOf(answer([link()], { workspaces: reachable }), orgs)).toEqual(reachable);
  // In two workspaces, answered in one: nothing to choose.
  expect(surfaceWorkspaceChoice(link(), surfaceWorkspacesOf(answer([link()], { workspaces: reachable }), orgs))).toBe(
    false,
  );
  expect(surfaceWorkspacesOf(answer([link()]), orgs)).toEqual([...reachable, { orgId: "o2", name: "Northwind" }]);
  expect(surfaceWorkspacesOf(undefined, orgs)).toHaveLength(2);
});

test("a link asked for from the surface waits for both digits its chat shows; one made by a code waits for none", () => {
  expect(linkDigits(" 4a 27")).toBe("42");
  expect(linkDigits("7")).toBe("7");
  expect(linkConfirmReady({ asked: true }, "")).toBe(false);
  expect(linkConfirmReady({ asked: true }, "4")).toBe(false);
  expect(linkConfirmReady({ asked: true }, "42")).toBe(true);
  expect(linkConfirmReady({ asked: false }, "")).toBe(true);
  // A server from before it says nothing of how the link was made.
  expect(linkConfirmReady({}, "")).toBe(true);
});

test("every surface of the answer, an older server's one as the chat's (ADR 0322)", () => {
  const pending = link({ id: "p2", status: "pending" });
  const answer: SurfaceLinks = {
    surfaces: [
      { id: "example chat", name: "Example Chat", reply: "chat", allowed: true, links: [], workspaces: [] },
      { id: "example social", name: "Example Social", reply: "app", allowed: true, links: [pending], workspaces: [] },
    ],
    surface: { name: "Example Chat" },
    allowed: true,
    links: [],
  };
  const [chat, social] = surfacesOf(answer);
  expect(chat).toMatchObject({ id: "example chat", reply: "chat", surface: { name: "Example Chat" } });
  expect(surfaceRowOf(social, NOW)).toMatchObject({ kind: "pending", surface: "Example Social" });
  expect(surfacesOf({ surface: { name: "Example Chat" }, allowed: true, links: [] })).toEqual([
    { id: "example chat", reply: "chat", surface: { name: "Example Chat" }, allowed: true, links: [] },
  ]);
  expect(surfacesOf({ surface: null, allowed: false, links: [] })).toEqual([]);
});

test("the posts a message from a surface replied to or quoted read as quote lines with nothing to open", () => {
  expect(
    outsideQuotesOf({
      outsideContext: [{ kind: "quoted", author: "@someone_else", text: "Our launch is on Friday." }, { text: 1 }],
    }),
  ).toEqual([
    {
      messageId: "",
      threadId: null,
      author: { type: "app", id: null },
      authorName: "someone_else",
      excerpt: "Our launch is on Friday.",
    },
  ]);
  expect(outsideQuotesOf(undefined)).toEqual([]);
});

test("an outside post opens on its surface, and its author's profile is read off the post's own address", () => {
  const [post, other, odd] = outsideQuotesOf({
    outsideContext: [
      { kind: "quoted", author: "@Someone_Else", text: "a", url: "https://social.example.com/someone_else/status/9" },
      { kind: "quoted", author: "@bea", text: "b", url: "https://toots.example.com/@bea/112" },
      { kind: "quoted", author: "@cy", text: "c", url: "https://social.example.com/i/web/status/9" },
    ],
  });
  expect([post?.url, post?.authorUrl]).toEqual([
    "https://social.example.com/someone_else/status/9",
    "https://social.example.com/someone_else",
  ]);
  expect(other?.authorUrl).toBe("https://toots.example.com/@bea");
  // An address that doesn't name the author: the post opens, the handle stays words.
  expect([odd?.url, odd?.authorUrl]).toEqual(["https://social.example.com/i/web/status/9", undefined]);
  const [bad] = outsideQuotesOf({ outsideContext: [{ kind: "quoted", author: "@x", text: "d", url: "data:x" }] });
  expect([bad?.url, bad?.authorUrl]).toEqual([undefined, undefined]);
  const [plain] = outsideQuotesOf({
    outsideContext: [{ kind: "quoted", author: "@x", text: "e", url: "http://social.example.com/x/status/1" }],
  });
  expect([plain?.url, plain?.authorUrl]).toEqual([undefined, undefined]);
  expect(postAuthorUrl("not a url", "@x")).toBeNull();
  expect(postAuthorUrl("https://social.example.com/", "@")).toBeNull();
});

test("back from a surface's sign-in page: a confirm no longer waiting reads as expired, once the list is loaded", () => {
  expect(surfaceReturnLine("pending", true, true)).toBeUndefined();
  expect(surfaceReturnLine("pending", true, false)).toBe("expired");
  expect(surfaceReturnLine("pending", false, false)).toBeUndefined();
  expect(surfaceReturnLine("denied", true, false)).toBe("denied");
  expect(surfaceReturnLine(undefined, true, false)).toBeUndefined();
});
