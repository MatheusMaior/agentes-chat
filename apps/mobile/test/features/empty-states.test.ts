import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { titleOfSlug } from "@agenteschat/client/lib/wiki";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";
import { createItems, mayCreate } from "../../src/features/new/logic";
import { type EmptyPlace, firstUseCopy, loadFailure } from "../../src/features/shared/first-use";

const source = (file: string) => readFileSync(join(import.meta.dir, "../../src/features", file), "utf8");
const places = Object.keys(featureKeysEn.empty) as EmptyPlace[];
const at = (tree: object, key: string) =>
  key
    .replace(/^mobile\./, "")
    .split(".")
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], tree);

describe("who gets the first step", () => {
  test("a permission: only who holds it", () => {
    const gates = {
      agent: "create_agents",
      channel: "create_channels",
      task: "post",
      wiki: "edit_wiki",
      invite: "invite_people",
    } as const;
    for (const [item, permission] of Object.entries(gates) as [keyof typeof gates, string][]) {
      expect(mayCreate({ permissions: [permission] }, item)).toBe(true);
      expect(mayCreate({ permissions: ["read"] }, item)).toBe(false);
    }
  });

  test("a routine: who may make one for some agent, its owner or editors included, never the permission alone", () => {
    expect(mayCreate({ permissions: ["read"] }, "routine", { createsRoutines: true })).toBe(true);
    // "Create routines" reaches only the agents whose audience takes the person, and a routine asks its agent on its
    // creator's behalf (ADR 0085 addendum of 2026-11-17): the server says which on each agent (`canManageRoutines`,
    // `canTalk`: `createsRoutinesFor`), so the key with none of them starts nothing.
    expect(mayCreate({ permissions: ["manage_routines"] }, "routine")).toBe(false);
    expect(mayCreate({ permissions: ["manage_routines"] }, "routine", { createsRoutines: false })).toBe(false);
    expect(mayCreate({ permissions: ["read"] }, "routine")).toBe(false);
  });

  test("New offers the same as the empty states", () => {
    const org = { permissions: ["post", "edit_wiki"] };
    expect(createItems(org, { createsRoutines: true })).toEqual(["task", "routine", "wiki"]);
    // Both read it from the agents the same way.
    for (const file of ["new/NewScreen.tsx", "routines/RoutinesScreen.tsx"])
      expect(source(file)).toContain("const createsRoutines = dir.agents.some((a) => createsRoutinesFor(a));");
  });
});

describe("the words", () => {
  test("who can act reads what the place gives, who can't reads who does it", () => {
    expect(firstUseCopy("routines", true)).toEqual({
      title: "mobile.empty.routines.title",
      text: "mobile.empty.routines.text",
    });
    expect(firstUseCopy("routines", false)).toEqual({
      title: "mobile.empty.routines.viewerTitle",
      text: "mobile.empty.routines.viewerText",
    });
  });

  test("a place anyone can act on has one set of words", () => {
    expect(firstUseCopy("memory", false).title).toBe("mobile.empty.memory.title");
  });

  test("every place has its words in both languages, in pairs, leading with what it gives", () => {
    for (const place of places)
      for (const acts of [true, false]) {
        const { title, text } = firstUseCopy(place, acts);
        for (const tree of [featureKeysEn, featureKeysPtBR]) {
          expect(typeof at(tree, title)).toBe("string");
          expect(typeof at(tree, text)).toBe("string");
          expect(at(tree, title)).not.toMatch(/^(No |Nenhum|Nada ainda|Sem )/);
        }
      }
  });

  test("a personal workspace reads its own words where the place has them, the usual ones otherwise (ADR 0159)", () => {
    expect(firstUseCopy("agents", true, true)).toEqual({
      title: "mobile.empty.agents.titlePersonal",
      text: "mobile.empty.agents.textPersonal",
    });
    expect(firstUseCopy("people", false, true)).toEqual({
      title: "mobile.empty.people.viewerTitlePersonal",
      text: "mobile.empty.people.viewerTextPersonal",
    });
    // A word with no personal sibling keeps the team's (Tasks' viewer line fits both).
    expect(firstUseCopy("tasks", false, true)).toEqual({
      title: "mobile.empty.tasks.viewerTitlePersonal",
      text: "mobile.empty.tasks.viewerText",
    });
    expect(firstUseCopy("routines", true, true)).toEqual(firstUseCopy("routines", true));
    // A team's workspace never reads them.
    expect(firstUseCopy("agents", true)).toEqual({
      title: "mobile.empty.agents.title",
      text: "mobile.empty.agents.text",
    });
    expect(source("shared/FirstUse.tsx")).toContain("firstUseCopy(place, acts, isPersonal(");
  });

  test("no semicolons or long dashes, and nothing about a support team", () => {
    for (const tree of [featureKeysEn.empty, featureKeysPtBR.empty])
      expect(JSON.stringify(tree)).not.toMatch(/;|—|suporte|support/i);
  });
});

test("a link to a page that doesn't exist names it from its slug", () => {
  expect(titleOfSlug("processos/deploy-final")).toBe("deploy final");
  expect(titleOfSlug("onboarding")).toBe("onboarding");
});

describe("a load that failed", () => {
  test("on its own line by default (a sheet, a section), one centred block only as a page's whole body", () => {
    expect(loadFailure()).toEqual({
      size: "inline",
      title: "mobile.common.loadFailed",
      subtitle: null,
      variant: "secondary",
    });
    expect(loadFailure("page")).toEqual({
      size: "page",
      title: "mobile.common.loadFailedTitle",
      subtitle: "mobile.common.loadFailedHint",
      variant: "primary",
    });
    expect(loadFailure("panel")).toEqual({
      size: "panel",
      title: "mobile.common.loadFailed",
      subtitle: null,
      variant: "primary",
    });
  });
});
