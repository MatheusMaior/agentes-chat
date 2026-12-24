import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError, type SurfaceLink, type SurfaceLinks } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { RENEW_BEFORE_MS, surfaceRowOf, surfaceWorkspaceChoice } from "@agenteschat/client/lib/surface-links";
import {
  askExpiredShown,
  codeIsStale,
  codeLeftText,
  linkAssistant,
  linkRanOut,
  linkStep,
  quietHoursText,
  surfaceReturnOf,
  surfaceRowText,
  surfaceSenderText,
  surfaceTagText,
  surfaceWorkspaceText,
} from "../../src/features/me/surface";
import { translator } from "./fixtures";

const NOW = Date.parse("2026-11-16T12:00:00.000Z");
const SURFACE = "Example Chat";
const LONG_DISPLAY = "+1 555 0100 0101 0102 0103 0104 0105 0106 0107 0108 0109 0110 0111";
const LONG_PROFILE = "Ana 🌿 من فريق المبيعات Theo example.com 🚀 a very long profile name";
/** The longest name `SURFACE_NAME` allows (32 characters), with one long unbroken word. */
const LONG_SURFACE = "Example Chat Longunbrokenwordxyz";

const link = (over: Partial<SurfaceLink> = {}): SurfaceLink => ({
  id: "l1",
  status: "pending",
  display: "5511900000001",
  profileName: "Ana",
  orgId: "o1",
  orgName: "Acme",
  createdAt: new Date(NOW - 60_000).toISOString(),
  confirmedAt: null,
  nudge: { on: true, afterHours: 4, quietFrom: 22, quietTo: 8 },
  expiresAt: new Date(NOW + 9 * 60_000).toISOString(),
  ...over,
});
const links = (list: SurfaceLink[], over: Partial<SurfaceLinks> = {}): SurfaceLinks => ({
  surface: { name: SURFACE },
  allowed: true,
  links: list,
  ...over,
});

describe("the row in Linked accounts", () => {
  test("none offers Link with the assistant's line, pending waits, active shows the sender with On", async () => {
    const t = await translator("en");
    const none = surfaceRowOf(links([]), NOW);
    if (none.kind === "hidden") throw new Error("hidden");
    expect(surfaceRowText(t, none, "Lodi")).toEqual({ hint: "Lodi can message you there", value: "Link" });
    expect(surfaceRowText(t, none, null)).toEqual({ value: "Link" });

    const pending = surfaceRowOf(links([link()]), NOW);
    if (pending.kind === "hidden") throw new Error("hidden");
    expect(pending.kind).toBe("pending");
    expect(surfaceRowText(t, pending, "Lodi")).toEqual({ sub: "A sender is waiting for you to confirm" });

    const active = surfaceRowOf(links([link({ status: "active", expiresAt: null })]), NOW);
    if (active.kind === "hidden") throw new Error("hidden");
    expect(surfaceRowText(t, active, "Lodi")).toEqual({ sub: "+55 (11) 90000-0001", below: "Ana", value: "On" });
  });

  test("the sheet's confirm step names the sender formatted, and only through the shared helper", () => {
    expect(surfaceSenderText(link())).toEqual({ display: "+55 (11) 90000-0001", profileName: "Ana" });
    expect(surfaceSenderText(link({ display: null }))).toEqual({ display: null, profileName: "Ana" });
    const src = readFileSync(join(import.meta.dir, "../../src/features/me/SurfaceLink.tsx"), "utf8");
    expect(src).toContain("surfaceSenderText(link)");
    expect(src).not.toMatch(/\{link\.(display|profileName)\}/);
  });

  test("worst case: the whole display and profile name, never cut, and only one line when the other is missing", async () => {
    const t = await translator("en");
    const row = surfaceRowOf(
      links([link({ status: "active", display: LONG_DISPLAY, profileName: LONG_PROFILE, expiresAt: null })], {
        surface: { name: LONG_SURFACE },
      }),
      NOW,
    );
    if (row.kind !== "active") throw new Error(row.kind);
    expect(row.surface).toBe(LONG_SURFACE);
    expect(surfaceRowText(t, row, "Lodi")).toEqual({ sub: LONG_DISPLAY, below: LONG_PROFILE, value: "On" });
    expect(surfaceRowText(t, { ...row, link: { ...row.link, display: null } }, "Lodi")).toEqual({
      sub: LONG_PROFILE,
      value: "On",
    });
  });
});

describe("the sheet", () => {
  test("code, then confirm once a pending link arrives, then linked", () => {
    expect(linkStep(surfaceRowOf(links([]), NOW), false)).toBe("code");
    expect(linkStep(surfaceRowOf(links([link()]), NOW), false)).toBe("confirm");
    expect(linkStep(surfaceRowOf(links([link({ status: "active" })]), NOW), true)).toBe("linked");
    // A pending link past its 10 minutes goes back to a fresh code.
    const old = link({ expiresAt: new Date(NOW - 1).toISOString() });
    expect(linkStep(surfaceRowOf(links([old]), NOW), false)).toBe("code");
  });

  test("a fresh code before the shown one runs out", () => {
    expect(codeIsStale(null, NOW)).toBe(true);
    expect(codeIsStale(NOW + RENEW_BEFORE_MS + 1, NOW)).toBe(false);
    expect(codeIsStale(NOW + RENEW_BEFORE_MS, NOW)).toBe(true);
  });

  test("the countdown under the code", async () => {
    const t = await translator("en");
    expect(codeLeftText(t, NOW + 9 * 60_000 + 41_000, NOW)).toBe("Valid for 9:41");
    expect(codeLeftText(t, NOW - 5000, NOW)).toBe("Valid for 0:00");
  });

  test("the consent line sits directly above Confirm, in the recorded words", async () => {
    const src = readFileSync(join(import.meta.dir, "../../src/features/me/SurfaceLink.tsx"), "utf8");
    const consent = src.indexOf('rightHandSays(t, chat ? "surface.link.consent"');
    const confirm = src.indexOf('label={t("surface.link.confirm")}');
    expect(consent).toBeGreaterThan(0);
    expect(confirm).toBeGreaterThan(consent);
    expect(src.slice(consent, confirm)).not.toMatch(/<Text/);
    const en = await translator("en");
    expect(en("surface.link.consent", { assistant: "Lodi", surface: SURFACE })).toBe(
      "Lodi by agentes.chat may message you on Example Chat about your workspaces, and call you only when something is urgent and you allow it. Write stop to turn this off.",
    );
    const pt = await translator("pt-BR");
    expect(pt("surface.link.consent", { assistant: "Lodi", surface: SURFACE })).toContain("Escreva parar");
  });

  test("a link asked for from the chat app: its hint and refusals are said in words", async () => {
    const t = await translator("en");
    expect(t("surface.link.digitsHint", { surface: SURFACE })).toBe(
      "Type the two digits Example Chat shows you. You get one try.",
    );
    for (const code of ["surface.digits_wrong", "surface.digits_needed"]) {
      const line = errorText(t, new ApiError(403, code, "raw"));
      expect(line).not.toBe("raw");
      expect(line).toContain("digits");
    }
  });

  test("the confirm step waits only while the agents load, then names the right hand or the generic label", () => {
    const lodi = [{ builtin: "right_hand" as const, name: "Lodi" }];
    expect(linkAssistant({ isPending: true, data: undefined })).toBeUndefined();
    expect(linkAssistant({ isPending: false, data: lodi })).toBe("Lodi");
    // No right hand in that workspace, or the agents failed: the server's confirm says why if it refuses.
    expect(linkAssistant({ isPending: false, data: [{ builtin: null, name: "Theo" }] })).toBeNull();
    expect(linkAssistant({ isPending: false, data: undefined })).toBeNull();
  });

  test("a pending link that runs out drops the confirm step and says why, one removed by Not me does not", async () => {
    const pending = link();
    const later = Date.parse(pending.expiresAt as string) + 1;
    expect(surfaceRowOf(links([pending]), NOW).kind).toBe("pending");
    expect(surfaceRowOf(links([pending]), later).kind).toBe("none");
    expect(linkRanOut(pending, later)).toBe(true);
    expect(linkRanOut(pending, NOW)).toBe(false);
    expect(linkRanOut(link({ expiresAt: null }), later)).toBe(false);
    const src = readFileSync(join(import.meta.dir, "../../src/features/me/SurfaceLink.tsx"), "utf8");
    expect(src).toContain("surfaceRowOf(entry, now)");
    expect(src).toContain('setError(t("errors.surface.linkGone"))');
    const t = await translator("en");
    expect(t("errors.surface.linkGone")).toContain("Make a new code");
  });

  test("back from the sign-in page: only the named surface's row opens, with a known result or none", () => {
    expect(surfaceReturnOf({ surface: "chat", result: "denied" }, "chat")).toEqual({ result: "denied" });
    expect(surfaceReturnOf({ surface: "chat", result: "bogus" }, "chat")).toEqual({ result: undefined });
    expect(surfaceReturnOf({ surface: "chat" }, "chat")).toEqual({ result: undefined });
    expect(surfaceReturnOf({ surface: "other", result: "denied" }, "chat")).toBeNull();
    expect(surfaceReturnOf({ result: "denied" }, "chat")).toBeNull();
  });

  test("the request's email after it ran out: the code step says so, until the person starts again or reopens", async () => {
    expect(askExpiredShown(true, null)).toBe(true);
    // Not from the email, or the error already says why (it ran out while the sheet was open, a refused confirm).
    expect(askExpiredShown(false, null)).toBe(false);
    expect(askExpiredShown(true, "That request ran out.")).toBe(false);
    const t = await translator("en");
    expect(t("surface.link.askExpired", { surface: SURFACE })).toContain("Example Chat");
  });
});

describe("the mark on messages", () => {
  test("via the surface, and forwarded there, by the server's name for it", async () => {
    const t = await translator("en");
    const data = links([]);
    const via = { via: { kind: "surface", surface: "example chat", linkId: "l1" } };
    expect(surfaceTagText(t, via, "Ana", data)).toEqual({
      label: "via Example Chat",
      hint: "Sent by Ana on Example Chat",
      mark: null,
      href: null,
    });
    // A public post's opens that post.
    const posted = { via: { ...via.via, url: "https://social.example.com/ana/status/1001" } };
    expect(surfaceTagText(t, posted, "Ana", data)?.href).toBe("https://social.example.com/ana/status/1001");
    // The logo named like the surface, for one written there; a forwarded one keeps its own glyph.
    const named = { via: { kind: "surface", surface: "examplechat", linkId: "l1" } };
    expect(surfaceTagText(t, named, "Ana", data)?.mark).toBe("/connectors/examplechat.svg");
    expect(surfaceTagText(t, { via: { ...named.via, forwarded: true } }, "Ana", data)?.mark).toBeNull();
    expect(surfaceTagText(t, { via: { ...via.via, forwarded: true } }, "Ana", data)?.label).toBe(
      "forwarded via Example Chat",
    );
    // Before the links answer is read, or after the surface was renamed, the id stands in, capitalized as on the web.
    expect(surfaceTagText(t, via, "Ana", undefined)?.label).toBe("via Example chat");
    expect(surfaceTagText(t, via, "Ana", links([], { surface: { name: "Renamed" } }))?.label).toBe("via Example chat");
    const long = { via: { kind: "surface", surface: LONG_SURFACE.toLowerCase() } };
    expect(surfaceTagText(t, long, "Ana", links([], { surface: { name: LONG_SURFACE } }))?.label).toBe(
      `via ${LONG_SURFACE}`,
    );
    expect(surfaceTagText(t, { via: { kind: "app", name: "Claude" } }, "Ana", data)).toBeNull();
    expect(surfaceTagText(t, null, "Ana", data)).toBeNull();
  });
});

test("the nudge's quiet hours on the reader's clock, in every language (ADR 0234)", async () => {
  const nudge = { on: true, afterHours: 4, quietFrom: 22, quietTo: 8 };
  expect(quietHoursText(await translator("en"), "en-US", nudge)).toBe("10:00 PM to 8:00 AM");
  expect(quietHoursText(await translator("pt-BR"), "pt-BR", nudge)).toBe("22:00 às 08:00");
  expect(quietHoursText(await translator("de"), "de", nudge)).toBe("22:00 bis 08:00");
});

test("the workspace that answers: its own row for someone in several, picked in the sheet", async () => {
  const orgs = [
    { orgId: "o1", name: "Acme" },
    { orgId: "o2", name: "Northwind Industries Holdings and Partners Worldwide Operations" },
  ];
  const active = link({ status: "active", expiresAt: null });
  // One workspace, and it answers: no row. Another one, or the link's own gone: the row.
  expect(surfaceWorkspaceChoice(active, orgs.slice(0, 1))).toBe(false);
  expect(surfaceWorkspaceChoice(active, orgs)).toBe(true);
  expect(surfaceWorkspaceChoice({ orgId: null }, orgs.slice(0, 1))).toBe(true);
  expect(surfaceWorkspaceChoice({ orgId: null }, [])).toBe(false);

  const en = await translator("en");
  expect(en("surface.workspace.title")).toBe("Answering in");
  expect(surfaceWorkspaceText(en, active, orgs)).toBe("Acme");
  expect(surfaceWorkspaceText(en, { orgId: "o2" }, orgs)).toBe(orgs[1]?.name ?? "");
  expect(surfaceWorkspaceText(en, { orgId: null }, orgs)).toBe("Choose a workspace");
  expect(surfaceWorkspaceText(await translator("pt-BR"), { orgId: "gone" }, orgs)).toBe("Escolha um workspace");
  expect(en("surface.workspace.hint", { surface: SURFACE })).toBe(
    "On Example Chat you talk to one workspace at a time.",
  );
});
