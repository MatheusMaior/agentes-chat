import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import {
  APPROVALS_LEVELS,
  approvalsLevelLine,
  approvalsLevelOf,
  approvalsLevelText,
  askingCapability,
  asksLine,
  auditUnasked,
  changesWhenAsks,
  followsWorkspace,
  levelsBefore,
  ownApprovalsCount,
  sensitiveAsks,
  shownApprovalsLevel,
} from "../src/lib/approvals-level";
import { workspaceBudgetText } from "../src/lib/new-agent";
import { pluginCapabilities } from "../src/lib/plugins";

const LOCALES = join(import.meta.dir, "../../i18n/src/locales");
const i18n = i18next.createInstance();
void i18n.init({ lng: "pt-BR", resources, initAsync: false, interpolation: { escapeValue: false } });

test("an agent that follows the workspace says which level holds; the workspace's budget says how much", () => {
  const idle = { isPending: false };
  expect(approvalsLevelLine(i18n.t, { approvalsLevel: "risky", approvalsLevelOwn: false }, idle)).toBe(
    "Só o arriscado · do workspace",
  );
  expect(approvalsLevelLine(i18n.t, { approvalsLevel: "never", approvalsLevelOwn: true }, idle)).toBe(
    "Nunca perguntar",
  );
  // A change on its way shows the level asked for, its own.
  const saving = { isPending: true, variables: { approvalsLevel: "always" as const } };
  expect(approvalsLevelLine(i18n.t, { approvalsLevel: "risky", approvalsLevelOwn: false }, saving)).toBe(
    "Sempre perguntar",
  );
  expect(workspaceBudgetText(i18n.t, "pt-BR", 20)).toMatch(/^Padrão \(US\$\s20\)$/);
  expect(workspaceBudgetText(i18n.t, "pt-BR", undefined)).toBe("Padrão do workspace");
});

test("an agent's level: its own, and risky from a server that doesn't say", () => {
  expect(APPROVALS_LEVELS).toEqual(["always", "risky", "never"]);
  expect(approvalsLevelOf({ approvalsLevel: "never" })).toBe("never");
  expect(approvalsLevelOf({})).toBe("risky");
  expect(approvalsLevelOf(undefined)).toBe("risky");
});

test("the risky level says posts go out without asking only where the server lets them, in every language", () => {
  const { t } = i18n;
  expect(approvalsLevelText(t, "risky", false)).toBe("Pergunta antes de enviar, pagar ou apagar de vez.");
  expect(approvalsLevelText(t, "risky", true)).toBe(
    "Pergunta antes de enviar, pagar ou apagar de vez. Posts e links públicos que você pediu saem sem perguntar de novo.",
  );
  for (const level of ["always", "never"] as const)
    expect(approvalsLevelText(t, level, true)).toBe(approvalsLevelText(t, level, false));
  const languages = readdirSync(LOCALES).filter((f) => f.endsWith(".json") && !f.endsWith(".source.json"));
  expect(languages).toHaveLength(12);
  for (const file of languages) {
    const { risky } = JSON.parse(readFileSync(`${LOCALES}/${file}`, "utf8")).approvalsLevel;
    expect(risky.textAsked, file).toStartWith(risky.text);
    expect(risky.textAsked.length, file).toBeGreaterThan(risky.text.length);
  }
});

test("while a change is on its way the row shows what was asked for", () => {
  const agent = { approvalsLevel: "risky" as const };
  expect(shownApprovalsLevel(agent, { isPending: false, variables: { approvalsLevel: "never" } })).toBe("risky");
  expect(shownApprovalsLevel(agent, { isPending: true, variables: { approvalsLevel: "never" } })).toBe("never");
  // Another field of the agent is being saved: the level stays as saved.
  expect(shownApprovalsLevel(agent, { isPending: true, variables: {} })).toBe("risky");
});

test("the audit marks a call that ran without its card because the agent never asks", () => {
  expect(auditUnasked({ details: { approvalsLevel: "never" } })).toBe(true);
  expect(auditUnasked({ details: { approvalRules: ["r1"] } })).toBe(false);
});

test("an agent follows the workspace only when the server says so, and the own ones are counted", () => {
  expect(followsWorkspace({ approvalsLevelOwn: false })).toBe(true);
  expect(followsWorkspace({ approvalsLevelOwn: true })).toBe(false);
  expect(followsWorkspace({})).toBe(false);
  expect(ownApprovalsCount([{ approvalsLevelOwn: true }, { approvalsLevelOwn: false }, {}])).toBe(1);
});

test("Change when it asks: a waiting request, for who decides it and manages its agent", () => {
  // The agent as the server sends it to me: `canManage` ("Edit agents" where it reaches, ADR 0085 addendum).
  const managed = { canManage: true };
  expect(changesWhenAsks(managed, { status: "pending", canDecide: true })).toBe(true);
  expect(changesWhenAsks(managed, { status: "pending", canDecide: false })).toBe(false);
  expect(changesWhenAsks(managed, { status: "approved", canDecide: true })).toBe(false);
  // Deciding it isn't setting its agent's level: someone's private agent stays out of reach of the key alone.
  expect(changesWhenAsks({ canManage: false }, { status: "pending", canDecide: true })).toBe(false);
  expect(changesWhenAsks({}, { status: "pending", canDecide: true })).toBe(false);
  expect(changesWhenAsks(undefined, { status: "pending", canDecide: true })).toBe(false);
});

test("what Undo puts back: one agent's choice, or every own choice I manage with the workspace's level", () => {
  const agents = [
    { id: "ada", approvalsLevel: "never" as const, approvalsLevelOwn: true, canManage: true },
    { id: "atlas", approvalsLevel: "risky" as const, approvalsLevelOwn: false, canManage: true },
    // Its own choice, on an agent I don't manage: the server would refuse setting it back.
    { id: "iara", approvalsLevel: "always" as const, approvalsLevelOwn: true, canManage: false },
  ];
  expect(levelsBefore("risky", agents, "atlas")).toEqual({
    workspace: "risky",
    agents: [{ id: "atlas", level: null }],
  });
  expect(levelsBefore("risky", agents, "ada")).toEqual({ workspace: "risky", agents: [{ id: "ada", level: "never" }] });
  expect(levelsBefore("always", agents)).toEqual({ workspace: "always", agents: [{ id: "ada", level: "never" }] });
});

test("a line that promises asking holds below never; at never it says agents act alone and where that changes", () => {
  const promise = "O que for sensível pede sua aprovação.";
  expect(sensitiveAsks("risky")).toBe(true);
  expect(sensitiveAsks("always")).toBe(true);
  // An older server doesn't send the level: it asks for what is risky.
  expect(sensitiveAsks(undefined)).toBe(true);
  expect(sensitiveAsks("never")).toBe(false);
  expect(asksLine(i18n.t, promise, "risky")).toBe(promise);
  expect(asksLine(i18n.t, promise, "never")).toBe(
    "Os agentes agem sem pedir sua aprovação. Mude isso em Configurações\u00a0›\u00a0Geral.",
  );
  // The agent concerned: Settings › General while it follows the workspace, its own page when it has its own level.
  expect(asksLine(i18n.t, promise, "never", { name: "Ada", approvalsLevelOwn: false })).toBe(
    "Ada age sem pedir sua aprovação. Mude isso em Configurações\u00a0›\u00a0Geral.",
  );
  expect(asksLine(i18n.t, promise, "never", { name: "Ada", approvalsLevelOwn: true })).toBe(
    "Ada age sem pedir sua aprovação. Mude isso na página do agente.",
  );
  expect(askingCapability(i18n.t, promise, "risky")).toEqual({ text: promise, asks: true });
  expect(askingCapability(i18n.t, promise, "never").asks).toBe(false);
  // A plugin's "ask" line follows the workspace's level too.
  const exists = (k: string) => i18n.exists(k);
  expect(pluginCapabilities(i18n.t, exists, "whatsapp", "risky").at(-1)?.asks).toBe(true);
  expect(pluginCapabilities(i18n.t, exists, "whatsapp", "never").at(-1)).toEqual({
    text: "Os agentes agem sem pedir sua aprovação. Mude isso em Configurações\u00a0›\u00a0Geral.",
    asks: false,
  });
});
