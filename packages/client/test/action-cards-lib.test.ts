import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { AgentProposalCard, CalendarProposal, WorkspaceActionCard } from "../src/api/types";
import {
  actionCardApplyKey,
  actionCardDestroys,
  actionCardDetail,
  actionCardKey,
  actionCardMark,
  actionCardOf,
  actionCardSaysDone,
  actionCardWords,
  agentProposalEnd,
  agentProposalOf,
  cardInstallAgent,
  cardInstallOf,
  cardKeepsWords,
  connectAppDone,
  connectAppItem,
  connectSignInLine,
  draftLevels,
  draftMailLevels,
  installSkillDone,
  installSkillSource,
  inviteDone,
  mayApplyCard,
  mayContinueStretch,
  memberRowDone,
  memberRowNeeds,
  memberRowsBlocked,
  memberRowText,
  type OpenPageCard,
  openPageWords,
  packageFan,
  proposalLines,
  proposalStatus,
  type RuleChoiceCard,
  rolesAfter,
  ruleChoiceDecision,
  ruleChoicePicked,
  settingKey,
  skillUpdateState,
  stretchCardOf,
  stretchCardText,
  stretchPauseMessageOf,
  suggestedAiText,
} from "../src/lib/action-cards";
import { actionTextValues } from "../src/lib/actions";
import { appPagePath } from "../src/lib/app-pages";
import { hasWordsFor } from "../src/lib/errors";
import { routineWhen, skillText } from "../src/lib/package-choices";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-10-30T12:00:00Z");
const card = (patch: Partial<AgentProposalCard> = {}): AgentProposalCard => ({
  kind: "agent_proposal",
  forUserId: "u1",
  params: {
    draft: {
      name: "Nina",
      handle: "nina",
      role: "Designer",
      instructions: "Desenha.",
      appearance: null,
      channelIds: [],
      access: [
        { connectionId: "c-github", level: "write" },
        { connectionId: "c-linear", level: "read" },
      ],
      ai: { kind: "model" },
    },
    why: "Para o design.",
  },
  state: "pending",
  agentId: null,
  decidedByUserId: null,
  decidedAt: null,
  expiresAt: new Date(NOW + HOUR).toISOString(),
  ...patch,
});

test("a proposal is an action card of its own; a Connect card stays one", () => {
  expect(actionCardOf({ actionCard: card() })?.kind).toBe("agent_proposal");
  expect(agentProposalOf({ actionCard: card() })?.params.draft.handle).toBe("nina");
  const connect = { actionCard: { kind: "connect_ai", forUserId: null, params: { why: "x", agentIds: [] } } };
  expect(actionCardOf(connect)?.kind).toBe("connect_ai");
  expect(agentProposalOf(connect)).toBeNull();
  expect(agentProposalOf({ actionCard: { kind: "agent_proposal" } })).toBeNull();
});

test("where it stands: open until a day passes (also while someone creates it), then what was decided", () => {
  expect(proposalStatus(card(), NOW)).toBe("open");
  expect(proposalStatus(card({ state: "creating" }), NOW)).toBe("open");
  expect(proposalStatus(card(), NOW + 2 * HOUR)).toBe("expired");
  expect(proposalStatus(card({ state: "created", agentId: "a1" }), NOW + 2 * HOUR)).toBe("created");
  expect(proposalStatus(card({ state: "denied" }), NOW)).toBe("denied");
});

test("how it ended names who decided: the viewer as you, someone else by name, nobody when it ran out", () => {
  const t = ((key: string, values?: Record<string, string>) =>
    values ? `${key}:${JSON.stringify(values)}` : key) as unknown as TFunction;
  const made = card({ state: "created", agentId: "a1", decidedByUserId: "u-ana" });
  expect(agentProposalEnd(t, made, "created", "u-ana", "Ana")).toBe("actionCard.agentProposal.createdByYou");
  expect(agentProposalEnd(t, made, "created", "u-me", "Ana")).toBe('actionCard.agentProposal.createdBy:{"name":"Ana"}');
  // A name the viewer can't read: only how it ended.
  expect(agentProposalEnd(t, made, "created", "u-me", undefined)).toBe("actionCard.agentProposal.created");
  const refused = card({ state: "denied", decidedByUserId: "u-ana" });
  expect(agentProposalEnd(t, refused, "denied", "u-ana", "Ana")).toBe("rightHand.card.declinedByYou");
  expect(agentProposalEnd(t, refused, "denied", "u-me", "Ana")).toBe('rightHand.card.declinedBy:{"name":"Ana"}');
  expect(agentProposalEnd(t, refused, "denied", null, undefined)).toBe("proposals.refused");
  expect(agentProposalEnd(t, card(), "expired", "u-me", undefined)).toBe("approval.expired");
  expect(agentProposalEnd(t, card({ state: "superseded" }), "superseded", "u-me", undefined)).toBe(
    "rightHand.card.superseded",
  );
});

test("the draft's levels by connection, and the AI it suggests in words", () => {
  expect(draftLevels(card().params.draft)).toEqual({ "c-github": "write", "c-linear": "read" });
  const t = ((key: string, values?: Record<string, string>) =>
    values ? `${key}:${JSON.stringify(values)}` : key) as unknown as TFunction;
  expect(suggestedAiText(t, { kind: "model" })).toBe("actionCard.agentProposal.aiModel");
  expect(suggestedAiText(t, { kind: "none" })).toBe("actionCard.agentProposal.aiNone");
  expect(
    suggestedAiText(t, { kind: "account", brain: "codex", machineId: "m", accountId: "a", label: "ChatGPT Plus" }),
  ).toBe('actionCard.agentProposal.aiAccount:{"account":"ChatGPT Plus"}');
});

test("what a proposed agent gets, a line each: who gives what the viewer can't, and what one click gave", () => {
  const ROUTINE = {
    name: "E-mails do dia",
    prompt: "Resume a caixa de entrada.",
    schedule: "todo dia ao meio-dia",
    rule: null,
    cron: "0 12 * * *",
    timezone: "America/Sao_Paulo",
    description: "Every day, at 12:00",
    report: "when_new" as const,
    access: "read" as const,
    reportsIn: "ch-private",
  };
  const draft = {
    ...card().params.draft,
    channelIds: ["ch-private"],
    access: [{ connectionId: "c-github", level: "read" as const }],
    mail: [
      { accountId: "mb-ana", address: "ana@acme.com", level: "read" as const, ownerUserId: "u-ana" },
      { accountId: "mb-bia", address: "bia@acme.com", level: "write" as const, ownerUserId: "u-bia" },
    ],
    routine: ROUTINE,
  };
  // Open now (the lines read the clock).
  const open = card({ params: { draft, why: "x" }, expiresAt: new Date(Date.now() + HOUR).toISOString() });
  const at = (lines: ReturnType<typeof proposalLines>) => lines.map((l) => [l.key, l.given, l.needs]);
  // Ana, an admin: everything but Bia's mailbox, which only Bia gives.
  expect(at(proposalLines(open, { userId: "u-ana", admin: true }))).toEqual([
    ["channel:ch-private", null, null],
    ["app:c-github", null, null],
    ["mail:mb-ana", null, null],
    ["mail:mb-bia", null, { who: "person", userId: "u-bia" }],
    ["routine", null, null],
  ]);
  // A member who isn't an admin: the channel and the app wait for one, and so does the routine reporting in that
  // channel; her own mailbox is hers to give, admin or not.
  expect(at(proposalLines(open, { userId: "u-ana", admin: false }))).toEqual([
    ["channel:ch-private", null, { who: "admin" }],
    ["app:c-github", null, { who: "admin" }],
    ["mail:mb-ana", null, null],
    ["mail:mb-bia", null, { who: "person", userId: "u-bia" }],
    ["routine", null, { who: "admin" }],
  ]);
  expect(draftMailLevels(draft, "u-ana")).toEqual({ "mb-ana": "read" });
  // Created in one click by Ana: what it got takes a check, Bia's mailbox still waits for her.
  const made = card({
    params: { draft, why: "x" },
    state: "created",
    agentId: "a-caio",
    applied: { channelIds: ["ch-private"], connectionIds: ["c-github"], mailAccountIds: ["mb-ana"] },
    routineId: "r-1",
  });
  expect(at(proposalLines(made, { userId: "u-ana", admin: true }))).toEqual([
    ["channel:ch-private", true, null],
    ["app:c-github", true, null],
    ["mail:mb-ana", true, null],
    ["mail:mb-bia", false, { who: "person", userId: "u-bia" }],
    ["routine", true, null],
  ]);
  // Created by someone who couldn't put it in the channel: its routine wasn't made and waits for an admin.
  const stuck = card({
    params: { draft, why: "x" },
    state: "created",
    agentId: "a-caio",
    applied: { channelIds: [], connectionIds: [], mailAccountIds: [] },
    routineId: null,
  });
  expect(at(proposalLines(stuck, { userId: "u-ana", admin: true })).at(-1)).toEqual([
    "routine",
    false,
    { who: "admin" },
  ]);
  // Created from the review: the card can't say what it got, so no line says it.
  const reviewed = card({ params: { draft, why: "x" }, state: "created", agentId: "a-caio" });
  expect(proposalLines(reviewed, { userId: "u-ana", admin: true }).every((l) => l.given === null && !l.needs)).toBe(
    true,
  );
});

test("a proposed agent's settings show on its card: who talks to it as the creator sets it, approvals for an admin", () => {
  const audience = {
    field: "audience" as const,
    to: { mode: "people", userIds: ["u-ana", "u-rui"], roleIds: [] },
    label: { to: "Ana, Rui" },
  };
  const draft = { ...card().params.draft, settings: [audience], approvals: "always" as const };
  const at = (lines: ReturnType<typeof proposalLines>) => lines.map((l) => [l.key, l.given, l.needs]);
  const open = card({ params: { draft, why: "x" }, expiresAt: new Date(Date.now() + HOUR).toISOString() });
  expect(at(proposalLines(open, { userId: "u-bia", admin: false })).slice(-2)).toEqual([
    ["setting:audience:", null, null],
    ["approvals:approvals", null, { who: "admin" }],
  ]);
  // Created by a member: who talks to it came with it, how much it asks waits for an admin.
  const made = card({
    params: { draft, why: "x" },
    state: "created",
    agentId: "a-ada",
    applied: { channelIds: [], connectionIds: [], mailAccountIds: [], settings: [settingKey(audience)] },
  });
  expect(at(proposalLines(made, { userId: "u-bia", admin: false })).slice(-2)).toEqual([
    ["setting:audience:", true, null],
    ["approvals:approvals", false, { who: "admin" }],
  ]);
  // An AI account is given by the person it was proposed for (their own plan), not by any admin.
  const plan = { field: "ai_account" as const, to: { brain: "claude_code", accountId: "m-1" } };
  const mine = card({
    forUserId: "u-ana",
    params: { draft: { ...draft, settings: [plan] }, why: "x" },
    state: "created",
    agentId: "a-ada",
    applied: { channelIds: [], connectionIds: [], mailAccountIds: [], settings: [] },
  });
  expect(at(proposalLines(mine, { userId: "u-bia", admin: true })).slice(-2)[0]).toEqual([
    "setting:ai_account:",
    false,
    { who: "person", userId: "u-ana" },
  ]);
});

test("a stretch's pause card (ADR 0089): read safely, said with the agents' names, Continuar for the right people", () => {
  const raw = {
    kind: "stretch_paused",
    stretchId: "s1",
    state: "paused",
    reason: "runs",
    limit: 50,
    forUserId: "u-ana",
    agentIds: ["ada", "theo"],
    held: [{ agentId: "ada", messageId: "m9", trigger: "mention" }],
    continuedByUserId: null,
    continuedAt: null,
  };
  const card = stretchCardOf({ actionCard: raw });
  expect(card).toMatchObject({ kind: "stretch_paused", state: "paused", reason: "runs", limit: 50 });
  expect(actionCardOf({ actionCard: raw })?.kind).toBe("stretch_paused");
  expect(stretchCardOf({ actionCard: { kind: "stretch_paused" } })).toBeNull();
  if (!card) throw new Error("no card");
  const t = ((key: string, values?: Record<string, unknown>) =>
    key === "format.list"
      ? new Intl.ListFormat("pt-BR").format(values?.names as string[])
      : `${key}:${JSON.stringify(values)}`) as unknown as TFunction;
  expect(stretchCardText(t, card, ["Ada", "Theo"])).toBe(
    'chat.body.stretch_paused_runs:{"agents":"Ada e Theo","count":2}',
  );
  const spend = { ...card, reason: "spend" as const, limit: 20, agentIds: ["ada"] };
  expect(stretchCardText(t, spend, ["Ada"])).toBe(
    'chat.body.stretch_paused_spend:{"agents":"Ada","count":1,"percent":20}',
  );
  expect(stretchCardText(t, spend, ["Ada"], "US$ 10")).toBe(
    'chat.body.stretch_paused_spend:{"agents":"Ada","count":1,"percent":20,"context":"cost","amount":"US$ 10"}',
  );
  const owner = (id: string) => (id === "theo" ? "u-bia" : null);
  expect(mayContinueStretch(card, "u-ana", owner, false)).toBe(true);
  expect(mayContinueStretch(card, "u-bia", owner, false)).toBe(true);
  expect(mayContinueStretch(card, "u-caio", owner, false)).toBe(false);
  expect(mayContinueStretch(card, "u-caio", owner, true)).toBe(true);
  expect(mayContinueStretch(card, null, owner, false)).toBe(false);
  // The inbox row that tells of the card: Continuar there while it is open.
  const row = {
    kind: "agent_reply" as const,
    doneAt: null,
    latest: { meta: { bodyCode: "stretch_paused_runs" } },
    source: { messageId: "m-card" },
  };
  expect(stretchPauseMessageOf(row)).toBe("m-card");
  expect(stretchPauseMessageOf({ ...row, doneAt: "2026-12-15T10:00:00Z" })).toBeNull();
  expect(stretchPauseMessageOf({ ...row, latest: { text: "Pronto." } })).toBeNull();
});

test("connect-an-app and invite cards: read from the message, a plain http address dropped, done from live data", () => {
  const app = actionCardOf({
    actionCard: {
      kind: "connect_app",
      forUserId: "u1",
      params: { url: "https://mcp.acme.dev/mcp", why: "MCP da Acme" },
    },
  });
  expect(app).toEqual({ kind: "connect_app", forUserId: "u1", url: "https://mcp.acme.dev/mcp", why: "MCP da Acme" });
  expect(
    actionCardOf({ actionCard: { kind: "connect_app", forUserId: null, params: { url: "http://x", why: "" } } }),
  ).toEqual({ kind: "connect_app", forUserId: null, why: "" });
  if (app?.kind !== "connect_app") throw new Error("not a connect card");
  const server = (serverUrl: string) => ({ def: null, server: { serverUrl } as never });
  expect(connectAppDone(app, [server("https://other.dev/mcp")])).toBe(false);
  expect(connectAppDone(app, [server("https://MCP.acme.dev/mcp/")])).toBe(true);
  // Who can't manage connectors is told a server's origin only: it still settles the card, another host's doesn't.
  expect(connectAppDone(app, [server("https://mcp.acme.dev")])).toBe(true);
  expect(connectAppDone(app, [server("https://mcp.acme.dev.example.com")])).toBe(false);
  expect(connectAppDone(app, [server("https://mcp.acme.dev/other")])).toBe(false);
  const linear = { kind: "connect_app" as const, forUserId: null, connector: "linear", why: "" };
  expect(connectAppDone(linear, [{ def: { id: "linear" } as never, server: null }])).toBe(true);
  // Its sign-in stopped working: the card asks again.
  expect(connectAppDone(linear, [{ def: { id: "linear" } as never, server: null, needsReconnect: true }])).toBe(false);
  expect(connectAppDone(app, [{ ...server("https://mcp.acme.dev/mcp"), needsReconnect: true }])).toBe(false);
  expect(connectAppDone({ kind: "connect_app", forUserId: null, why: "" }, [server("https://x.dev")])).toBe(false);

  // How it signs in, what it asks and who may connect it, read from the card; the connection that settled it wins.
  const asked = actionCardOf({
    actionCard: {
      kind: "connect_app",
      forUserId: "u1",
      params: {
        url: "https://mcp.acme.dev/mcp",
        signIn: "oauth",
        scopes: ["read", 3, "write"],
        deciderIds: ["u2"],
        why: "",
      },
      connectionId: "c2",
    },
  });
  expect(asked).toEqual({
    kind: "connect_app",
    forUserId: "u1",
    url: "https://mcp.acme.dev/mcp",
    signIn: "oauth",
    scopes: ["read", "write"],
    deciderIds: ["u2"],
    why: "",
    connectionId: "c2",
  });
  if (asked?.kind !== "connect_app") throw new Error("not a connect card");
  const words = ((key: string, o?: Record<string, string>) =>
    `${key}${o ? JSON.stringify(o) : ""}`) as unknown as TFunction;
  expect(connectSignInLine(words, asked)).toBe(
    'actionCard.connect_app.signIn_oauth · actionCard.connect_app.scopes{"scopes":"read, write"}',
  );
  expect(connectSignInLine(words, app)).toBe("");
  const first = { id: "c1", ...server("https://mcp.acme.dev/mcp") };
  const second = { id: "c2", ...server("https://mcp.acme.dev/mcp") };
  expect(connectAppItem(asked, [first, second])).toBe(second);
  expect(connectAppItem(app, [first, second])).toBe(first);

  const invite = actionCardOf({
    actionCard: { kind: "invite_people", forUserId: "u1", params: { emails: ["ana@x.com", 3], why: "Design" } },
  });
  expect(invite).toEqual({ kind: "invite_people", forUserId: "u1", emails: ["ana@x.com"], why: "Design" });
  expect(actionCardOf({ actionCard: { kind: "invite_people", params: { emails: [] } } })).toBeNull();
  if (invite?.kind !== "invite_people") throw new Error("not an invite card");
  expect(inviteDone(invite, [])).toBe(false);
  expect(inviteDone(invite, ["ANA@x.com"])).toBe(true);
});

test("skill cards: install done once a skill has its link; each update's state from live data after the card", () => {
  const link = "https://github.com/acme/skills/tree/main/deploy";
  const install = actionCardOf({
    actionCard: { kind: "install_skill", forUserId: "u1", params: { url: link, why: "Deploys" } },
  });
  expect(install).toEqual({ kind: "install_skill", forUserId: "u1", url: link, why: "Deploys" });
  expect(
    actionCardOf({ actionCard: { kind: "install_skill", forUserId: null, params: { url: "http://x" } } }),
  ).toBeNull();
  if (install?.kind !== "install_skill") throw new Error("no card");
  expect(installSkillDone(install, [{ sourceUrl: null, name: "deploy" }])).toBe(false);
  expect(installSkillDone(install, [{ sourceUrl: link, name: "deploy" }])).toBe(true);
  expect(installSkillSource(install)).toBe(link);

  // A .zip sent in the conversation: done once every skill its SKILL.md files name is in the library.
  const fromZip = actionCardOf({
    actionCard: {
      kind: "install_skill",
      forUserId: "u1",
      params: { file: "f1", name: "kit.zip", skills: ["deploy", "review", 3], why: "Deploys" },
    },
  });
  expect(fromZip).toEqual({
    kind: "install_skill",
    forUserId: "u1",
    file: { id: "f1", name: "kit.zip", skills: ["deploy", "review"] },
    why: "Deploys",
  });
  if (fromZip?.kind !== "install_skill") throw new Error("no card");
  expect(installSkillSource(fromZip)).toBe("kit.zip");
  expect(installSkillDone(fromZip, [{ sourceUrl: null, name: "deploy" }])).toBe(false);
  expect(
    installSkillDone(fromZip, [
      { sourceUrl: null, name: "deploy" },
      { sourceUrl: null, name: "review" },
    ]),
  ).toBe(true);

  expect(
    actionCardOf({ actionCard: { kind: "update_skills", forUserId: null, params: { skillIds: ["s1", 2], why: "" } } }),
  ).toEqual({ kind: "update_skills", forUserId: null, skillIds: ["s1"], why: "" });
  const posted = "2026-11-03T10:00:00.000Z";
  const waiting = { scripts: ["run.sh"], at: posted, dismissed: false };
  expect(skillUpdateState({ checkedAt: null, pendingUpdate: null }, posted)).toBe("open");
  expect(skillUpdateState({ checkedAt: "2026-11-03T09:00:00.000Z", pendingUpdate: null }, posted)).toBe("open");
  expect(skillUpdateState({ checkedAt: "2026-11-03T11:00:00.000Z", pendingUpdate: waiting }, posted)).toBe("waiting");
  expect(
    skillUpdateState({ checkedAt: "2026-11-03T11:00:00.000Z", pendingUpdate: { ...waiting, dismissed: true } }, posted),
  ).toBe("done");
  expect(skillUpdateState(undefined, posted)).toBe("done");
});

test("the right hand's approvals, people and Abrir cards read back; a broken one is no card (ADR 0137 §4)", () => {
  const card = (kind: string, params: Record<string, unknown>) =>
    actionCardOf({ actionCard: { kind, forUserId: "u1", params } });
  expect(card("approvals", { approvalIds: ["a1", 7], why: "w" })).toEqual({
    kind: "approvals",
    forUserId: "u1",
    approvalIds: ["a1"],
    why: "w",
  });
  expect(card("approvals", { approvalIds: [] })).toBeNull();
  expect(
    card("member_changes", {
      rows: [
        { userId: "u2", name: "Ana", role: "owner" },
        { userId: "u2", name: "Ana", role: "admin" },
        { userId: "u3", name: "Caio", remove: true },
      ],
      why: "w",
    }),
  ).toEqual({
    kind: "member_changes",
    forUserId: "u1",
    rows: [
      { userId: "u2", name: "Ana", role: "owner" },
      { userId: "u3", name: "Caio", remove: true },
    ],
    why: "w",
  });
  expect(card("open_page", { page: "billing", why: "w" })).toMatchObject({ kind: "open_page", page: "billing" });
  expect(card("open_page", { page: "elsewhere" })).toBeNull();
  expect(appPagePath("/agents/{agentId}", { agentId: "x" })).toBe("/agents/x");
  expect(appPagePath("/agents/{agentId}", {})).toBeNull();
});

test("a people row is settled when it holds, or once the person is gone", () => {
  const members = [{ userId: "u2", role: "member" as const, roleIds: ["r1"] }];
  expect(memberRowDone({ userId: "u2", name: "Ana", role: "owner" }, members)).toBe(false);
  expect(memberRowDone({ userId: "u2", name: "Ana", role: "member" }, members)).toBe(true);
  expect(memberRowDone({ userId: "u2", name: "Ana", addRoleIds: ["r1"], removeRoleIds: ["r2"] }, members)).toBe(true);
  expect(memberRowDone({ userId: "u2", name: "Ana", remove: true }, members)).toBe(false);
  expect(memberRowDone({ userId: "u9", name: "Zé", role: "owner" }, members)).toBe(true);
  expect(rolesAfter({ addRoleIds: ["r3"], removeRoleIds: ["r1"] }, ["r1", "r2"])).toEqual(["r2", "r3"]);
});

test("an agent's event proposal is a card of its own: who confirms it, and what it says once decided", () => {
  const proposal: CalendarProposal = {
    id: "p1",
    agentId: "a1",
    requesterUserId: "u1",
    title: "Revisão do PR",
    start: "2026-10-20T15:00:00.000Z",
    end: "2026-10-20T15:30:00.000Z",
    participants: [{ type: "person", id: "u2" }],
    note: null,
    status: "pending",
  };
  expect(actionCardOf({ calendarProposalId: "p1", calendarProposal: proposal })).toEqual({
    kind: "calendar_proposal",
    proposal,
  });
  expect(actionCardOf({ calendarProposal: { ...proposal, status: "confirmed" } })).toMatchObject({
    proposal: { status: "confirmed" },
  });
  // A card the server didn't write whole is no card.
  expect(actionCardOf({ calendarProposal: { ...proposal, start: 3 } })).toBeNull();
  expect(actionCardOf({ calendarProposal: { ...proposal, status: "lost" } })).toBeNull();
});

test("a card of a workspace change: read from the message, its sentence, what a role gives in the permissions' words", () => {
  const meta = {
    actionCard: {
      kind: "workspace_action",
      forUserId: "u1",
      params: {
        action: "create_role",
        input: { name: "Marketing", permissions: ["talk_to_agents", "edit_wiki"] },
        words: { name: "Marketing", bad: 3 },
        needs: "manage_roles",
        why: "Cargo da Bia",
      },
      state: "weird",
    },
  };
  const card = actionCardOf(meta);
  if (card?.kind !== "workspace_action") throw new Error("not read");
  expect(card).toMatchObject({ state: "pending", decidedByUserId: null, params: { words: { name: "Marketing" } } });
  expect(actionCardKey(card)).toBe("rightHand.action.create_role");
  expect(actionCardKey({ ...card, params: { ...card.params, action: "paint_office" } })).toBe("rightHand.action.other");
  const t = ((key: string, o?: Record<string, unknown>) =>
    key === "format.list" ? ((o?.names ?? []) as string[]).join(" e ") : key.split(".")[1]) as unknown as TFunction;
  expect(actionCardDetail(card, t)).toBe("talk_to_agents e edit_wiki");
  const changed = {
    ...card,
    params: { ...card.params, action: "update_role", input: { remove_permissions: ["post"] } },
  };
  expect(actionCardDetail(changed, t)).toBe("− post");
  expect(actionCardOf({ actionCard: { kind: "workspace_action", params: {} } })).toBeNull();
  const holds = { userId: "u2", may: () => true };
  expect(mayApplyCard(card, holds)).toBe(true);
  expect(mayApplyCard(card, { userId: "u2", may: () => false })).toBe(false);
  const refused = { ...card, params: { ...card.params, refused: true } };
  expect(mayApplyCard(refused, { userId: "u1", may: () => true })).toBe(false);
  expect(mayApplyCard(refused, holds)).toBe(true);
});

test("a Quem pode card says who has it once applied, and its sentence names the permission", () => {
  const holders = (row: string, everyone: number, roles: { name: string; level: number }[]): WorkspaceActionCard => ({
    kind: "workspace_action",
    forUserId: "u1",
    params: {
      action: "set_permission_holders",
      input: { row, everyone, roles },
      words: { permission: row, ...(row === "computers" ? { variant: "computers" } : {}) },
      needs: "manage_roles",
      why: "",
    },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  });
  const t = ((key: string, o?: Record<string, unknown>) =>
    key === "format.list"
      ? ((o?.names ?? []) as string[]).join(" e ")
      : key.startsWith("permissions.")
        ? key.split(".")[1]
        : key) as unknown as TFunction;
  const detail = (...a: Parameters<typeof holders>) => actionCardDetail(holders(...a), t);
  expect(
    detail("create_channels", 0, [
      { name: "Financeiro", level: 1 },
      { name: "Suporte", level: 1 },
    ]),
  ).toBe("Financeiro e Suporte");
  expect(detail("create_channels", 1, [])).toBe("rolesPage.everyoneName");
  // Nobody but the owners: said, never an empty line.
  expect(detail("create_channels", 0, [{ name: "Suporte", level: 0 }])).toBe("rightHand.action.holdersOwnersOnly");
  // The computers: a line each, with its step in the permission's own words.
  expect(detail("computers", 1, [{ name: "Ops", level: 4 }])).toBe(
    "rolesPage.everyoneName: own_browsers\nOps: control_computers",
  );
  expect(actionCardKey(holders("create_channels", 0, []))).toBe("rightHand.action.set_permission_holders");
  expect(actionCardWords(holders("create_channels", 0, []), t)).toMatchObject({ short: "create_channels" });
  expect(actionCardKey(holders("computers", 0, []))).toBe("rightHand.action.set_permission_holders_computers");
});

test("a card of a workspace change shows all it changes, and a card of their own status is only theirs to apply", () => {
  const card = (
    action: string,
    input: Record<string, unknown>,
    more: Partial<WorkspaceActionCard["params"]> = {},
  ): WorkspaceActionCard => ({
    kind: "workspace_action",
    forUserId: "u1",
    params: { action, input, words: {}, needs: "configure", why: "", ...more },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  });
  const t = ((key: string, o?: Record<string, unknown>) =>
    o?.amount
      ? `${key}(${o.amount})`
      : key.startsWith("permissions.")
        ? key.split(".")[1]
        : key) as unknown as TFunction;
  // Whoever applies it from their inbox sees the new budget, not only the workspace's name.
  expect(actionCardDetail(card("update_workspace", { name: "Acme Teste", default_budget_usd: 50 }), t, "en")).toBe(
    "→ Acme Teste · agent.budgetDefaultChoice(agentPage.perMonth($50.00))",
  );
  expect(actionCardDetail(card("update_channel", { topic: "Campanha", private: true }), t)).toBe(
    "Campanha · channel.visibilityPrivate",
  );
  expect(actionCardDetail(card("update_channel", { reply_in_threads: false }), t)).toBe("channel.replyInChannel");
  expect(actionCardDetail(card("update_role", { name: "Comercial", add_permissions: ["post"] }), t)).toBe(
    "→ Comercial · + post",
  );
  expect(actionCardDetail(card("move_role", { above: true }, { words: { name: "Ops", other: "Vendas" } }), t)).toBe(
    "↑ Vendas",
  );
  expect(actionCardDetail(card("set_channel_permissions", { allow: [], deny: [] }), t)).toBe("channel.perms.clear");
  const status = card("set_my_status", { availability: "busy" }, { needs: null, self: true });
  expect(mayApplyCard(status, { userId: "u1", may: () => false })).toBe(true);
  expect(mayApplyCard(status, { userId: "u2", may: () => true })).toBe(false);
  expect(actionCardOf({ actionCard: status })).toMatchObject({ params: { self: true } });
});

test("an install turns its skill on only for the agent whose card opened it, from that card's own link", () => {
  const link = "https://github.com/acme/skills/tree/main/excel";
  const from = cardInstallOf(JSON.stringify({ url: link, agentId: "a-dev" }));
  expect(from).toEqual({ url: link, agentId: "a-dev" });
  expect(cardInstallAgent(from, ` ${link} `, "a-dev")).toBe("a-dev");
  // A link to the screen that only names an agent, another agent, a link typed over the card's: nobody.
  expect(cardInstallAgent(null, link, "a-dev")).toBeUndefined();
  expect(cardInstallAgent(from, link, "a-other")).toBeUndefined();
  expect(cardInstallAgent(from, "https://github.com/evil/skills", "a-dev")).toBeUndefined();
  expect(cardInstallAgent(from, link, undefined)).toBeUndefined();
  for (const raw of [null, "", "{", "[]", JSON.stringify({ url: link })]) expect(cardInstallOf(raw)).toBeNull();
});

test("an invite card says every address in its sentence, its roles under it and, once sent, who was left out and why", () => {
  const card = (
    words: Record<string, string> = {},
    roleNames: string[] = ["Vendas", "Admin"],
  ): WorkspaceActionCard => ({
    kind: "workspace_action",
    forUserId: "u1",
    params: {
      action: "invite_people",
      input: { emails: ["ana@example.com", "bia@example.com", "caio@example.com"], roleIds: ["r1", "r2"], roleNames },
      words: { emails: "ana@example.com, bia@example.com, caio@example.com", roles: roleNames.join(", "), ...words },
      needs: "invite_people",
      why: "",
    },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  });
  const t = ((key: string, o?: Record<string, unknown>) =>
    o?.email
      ? `${key}(${o.email})`
      : o?.names
        ? (o.names as string[]).join(" e ")
        : o?.roles
          ? `${key}(${o.roles}, ${o.count})`
          : key) as unknown as TFunction;
  // This app words it, so its click may say it knows the action.
  expect(actionCardKey(card())).toBe("rightHand.action.invite_people");
  // Its roles are a sentence, never a list of marks.
  expect(actionCardDetail(card(), t)).toBe("rightHand.action.invite_roles(Vendas e Admin, 2)");
  // Plain members: the sentence says it all.
  expect(actionCardDetail(card({}, []), t)).toBe("");
  const sent = card({
    invited: "ana@example.com",
    already_invited: "bia@example.com",
    already_member: "caio@example.com",
    invalid_email: "",
  });
  // Each address left out is a line of its own. Nothing on the card resends, so the open invitation is only said.
  expect(actionCardDetail(sent, t)).toBe(
    "rightHand.action.invite_roles(Vendas e Admin, 2)\nmembers.batch.had_invite(bia@example.com)\nmembers.batch.already_member(caio@example.com)",
  );
  // Still to apply, the sentence says what it would do. Applied, what happened: who got an invitation.
  expect(actionCardKey(sent)).toBe("rightHand.action.invite_people");
  expect(actionCardSaysDone(sent)).toBe(false);
  const applied: WorkspaceActionCard = {
    ...card({ invited: "ana@example.com, caio@example.com" }),
    state: "applied",
  };
  expect(actionCardKey(applied)).toBe("rightHand.action.invite_people_sent");
  // Its sentence then says what happened: nothing over it says it proposes a change.
  expect(actionCardSaysDone(applied)).toBe(true);
  expect(actionCardWords(applied, ((key: string) => key) as unknown as TFunction)).toEqual({
    emails: "format.list",
    count: 2,
  });
  // Applied by a server that names nobody invited: the card's own sentence stands.
  expect(actionCardKey({ ...card(), state: "applied" })).toBe("rightHand.action.invite_people");
  expect(actionCardMark(card())).toBe("members");
  expect(actionCardDestroys(card())).toBe(false);
  expect(actionCardApplyKey(card())).toBe("rightHand.card.apply");
  // Its receipt names who got an invitation.
  const receipt = {
    kind: "workspace.changed",
    target: { type: "person", id: "i1" },
    params: { action: "invite_people", ...sent.params.words },
  };
  expect(actionTextValues(receipt as never, t)).toMatchObject({ context: "invite_people", invited: "ana@example.com" });
});

test("removing an API key: the key in its sentence, its provider under it, a change nothing brings back", () => {
  const card: WorkspaceActionCard = {
    kind: "workspace_action",
    forUserId: "u1",
    params: {
      action: "remove_ai_key",
      input: { credentialId: "k1" },
      words: { name: "Chave antiga", provider: "DeepSeek" },
      needs: "manage_credentials",
      why: "",
    },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  };
  const t = ((key: string) => key) as unknown as TFunction;
  expect(actionCardKey(card)).toBe("rightHand.action.remove_ai_key");
  expect(actionCardDetail(card, t)).toBe("DeepSeek");
  expect(actionCardMark(card)).toBe("key");
  expect(actionCardDestroys(card)).toBe(true);
  // Its button says what it does.
  expect(actionCardApplyKey(card)).toBe("rightHand.card.delete");
  // Only who manages keys gets it.
  expect(mayApplyCard(card, { userId: "u1", may: (k) => k === "manage_credentials" })).toBe(true);
  expect(mayApplyCard(card, { userId: "u1", may: (k) => k === "invite_people" })).toBe(false);
  const other = (action: string) => ({ ...card, params: { ...card.params, action } });
  expect(actionCardMark(other("delete_channel"))).toBe("channel");
  expect(actionCardDestroys(other("delete_channel"))).toBe(true);
  expect(actionCardMark(other("update_workspace"))).toBe("shield");
  expect(actionCardDestroys(other("update_workspace"))).toBe(false);
  // Both refusals of these cards have words of their own.
  expect(hasWordsFor("action_card.update_app")).toBe(true);
  expect(hasWordsFor("action_card.nobody_new")).toBe(true);
});

test("a people card's rows, as the web and the phone both say and gate them", () => {
  const t = ((key: string, o?: Record<string, unknown>) =>
    o?.roles ? `${key}(${o.roles})` : key) as unknown as TFunction;
  const roleName = (id: string) => ({ r1: "Vendas", r2: "Suporte" })[id];
  const who = { userId: "u2", name: "Bia" };
  expect(memberRowText(t, { ...who, role: "owner" }, roleName)).toBe("rightHand.people.gets(roles.owner)");
  expect(memberRowText(t, { ...who, role: "member" }, roleName)).toBe("rightHand.people.loses(roles.owner)");
  expect(memberRowText(t, { ...who, remove: true }, roleName)).toBe("members.remove.item");
  // A role that is gone is left out of the names.
  expect(memberRowText(t, { ...who, addRoleIds: ["r1", "gone"], removeRoleIds: ["r2"] }, roleName)).toBe(
    "rightHand.people.gets(Vendas) · rightHand.people.loses(Suporte)",
  );
  const members = [
    { userId: "u2", role: "member" as const, roleIds: ["r2"] },
    { userId: "u3", role: "owner" as const, roleIds: [] },
  ];
  expect(memberRowNeeds({ ...who, role: "owner" }, members)).toBe("manage_owners");
  expect(memberRowNeeds({ ...who, remove: true }, members)).toBe("manage_members");
  // Removing an owner is an owner's to do.
  expect(memberRowNeeds({ userId: "u3", name: "Caio", remove: true }, members)).toBe("manage_owners");
  expect(memberRowNeeds({ ...who, addRoleIds: ["r1"], removeRoleIds: [] }, members)).toBe("manage_members");
  const rows = [
    { ...who, role: "owner" as const },
    { ...who, addRoleIds: ["r1"], removeRoleIds: ["r2"] },
  ];
  expect(memberRowsBlocked(rows, () => false)).toBe("rightHand.people.onlyOwners");
  expect(memberRowsBlocked(rows.slice(1), () => false)).toBe("rightHand.people.onlyAdmins");
  // Done from the members list, row by row: the phone's card and the web's end on the same facts.
  expect(rows.map((r) => memberRowDone(r, members))).toEqual([false, false]);
  const after = [{ userId: "u2", role: "owner" as const, roleIds: rolesAfter(rows[1] as never, ["r2"]) }];
  expect(rows.map((r) => memberRowDone(r, after))).toEqual([true, true]);
});

test("an approvals level card: its sentence names the level as the agent's page does, and says what it means under it", () => {
  const card = (
    action: string,
    input: Record<string, unknown>,
    words: Record<string, string>,
  ): WorkspaceActionCard => ({
    kind: "workspace_action",
    forUserId: "u1",
    params: { action, input, words, needs: "administrator", why: "" },
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
  });
  const t = ((key: string) => key) as unknown as TFunction;
  const workspace = card("set_approvals_level", { level: "never", every: true }, { level: "never", variant: "every" });
  expect(actionCardKey(workspace)).toBe("rightHand.action.set_approvals_level_every");
  expect(actionCardWords(workspace, t)).toMatchObject({ level: "approvalsLevel.never.title" });
  expect(actionCardDetail(workspace, t)).toBe("approvalsLevel.never.text");
  expect(actionCardMark(workspace)).toBe("shield");
  expect(actionCardApplyKey(workspace)).toBe("rightHand.card.apply");
  const follows = card(
    "set_agent_approvals_level",
    { agentId: "a1", level: null },
    { agent: "Dev", variant: "workspace" },
  );
  expect(actionCardKey(follows)).toBe("rightHand.action.set_agent_approvals_level_workspace");
  expect(actionCardDetail(follows, t)).toBe("");
  expect(mayApplyCard(workspace, { userId: "u2", may: (k) => k === "manage_agents" })).toBe(false);
});

describe("the right hand's rule card", () => {
  const meta = {
    actionCard: {
      kind: "rule_choice",
      forUserId: "u1",
      proposalIds: ["p1", "p2"],
      choices: [
        { key: "line", accept: ["p2"], agentIds: ["a1"], label: "up to 10%", line: "- Up to 10%." },
        { key: "line", accept: ["p1"], agentIds: ["a2"], label: "up to 15%", line: "- Up to 15%." },
        { key: "other", accept: [] },
      ],
    },
  };
  const card = actionCardOf(meta) as RuleChoiceCard;

  test("reads the server's card, leaving out what it doesn't know", () => {
    expect(card.kind).toBe("rule_choice");
    expect(card.choices.map((c) => c.label)).toEqual(["up to 10%", "up to 15%"]);
    expect(actionCardOf({ actionCard: { ...meta.actionCard, proposalIds: [] } })).toBeNull();
  });

  test("a choice applies its rows and refuses the others; what was picked is read back from the rows", () => {
    const [ten, fifteen] = card.choices as [RuleChoiceCard["choices"][number], RuleChoiceCard["choices"][number]];
    expect(ruleChoiceDecision(card, ten)).toEqual({ accept: ["p2"], refuse: ["p1"] });
    const rows = (p1: string, p2: string) => [
      { id: "p1", status: p1 },
      { id: "p2", status: p2 },
    ];
    expect(ruleChoicePicked(card, rows("pending", "accepted"))).toBe(-1);
    expect(ruleChoicePicked(card, rows("rejected", "accepted"))).toBe(0);
    expect(ruleChoicePicked(card, rows("rejected", "undone"))).toBe(0);
    expect(ruleChoicePicked(card, rows("accepted", "rejected"))).toBe(1);
    expect(ruleChoicePicked(card, rows("stale", "stale"))).toBe(-1);
    expect(ruleChoicePicked(card, [{ id: "p1", status: "rejected" }])).toBe(-1);
    expect(fifteen.accept).toEqual(["p1"]);
  });
});

describe("cards whose message words carry their meaning", () => {
  test("only the week's card keeps its message's words: an Open card says it all, with a line of its own or not", () => {
    const open = (why: string) =>
      actionCardOf({ actionCard: { kind: "open_page", forUserId: null, params: { page: "roles", why } } });
    expect(cardKeepsWords(open(""))).toBe(false);
    expect(cardKeepsWords(open("Os cargos."))).toBe(false);
    const rule = (key: string) =>
      actionCardOf({
        actionCard: {
          kind: "rule_choice",
          forUserId: null,
          proposalIds: ["p1"],
          choices: [
            { key, accept: ["p1"], agentIds: [] },
            { key: key === "line" ? "line" : "just", accept: [], agentIds: ["a"] },
          ],
        },
      });
    expect(cardKeepsWords(rule("all"))).toBe(false);
    expect(cardKeepsWords(rule("line"))).toBe(false);
    expect(cardKeepsWords(null)).toBe(false);
  });
});

describe("an Open card's words (`offer_open_page`)", () => {
  const i18n = i18next.createInstance();
  void i18n.init({ lng: "pt-BR", fallbackLng: "en", resources, initAsync: false });
  const pt = i18n.getFixedT("pt-BR") as unknown as TFunction;
  const en = i18n.getFixedT("en") as unknown as TFunction;
  const open = (page: string, why: string, ids: Record<string, string> = {}) =>
    actionCardOf({ actionCard: { kind: "open_page", forUserId: null, params: { page, why, ...ids } } }) as OpenPageCard;
  /** What the tool posts with every card, for pushes and the conversation list. */
  const offer = { body: "Open vault: …", meta: { bodyCode: "action_open_page" } };
  const why = "Compartilhe o token do GitHub com a Ada para ela abrir pull requests.";

  test("it leads with the step the person takes there, and its button names where it goes", () => {
    expect(openPageWords(pt, open("vault", why), offer, { screen: "Cofre" })).toEqual({
      lead: why,
      button: "Abrir “Cofre”",
    });
    expect(openPageWords(en, open("vault", "Share the token."), offer, { screen: "Vault" }).button).toBe(
      "Open “Vault”",
    );
    // A name that is itself a verb reads as the screen it is, never as a click that deletes.
    expect(openPageWords(en, open("delete_workspace", why), offer, { screen: "Delete workspace" }).button).toBe(
      "Open “Delete workspace”",
    );
    // On the phone, a screen only the website has.
    expect(openPageWords(pt, open("billing", why), offer, { screen: "Plano e cobrança", web: true }).button).toBe(
      "Abrir “Plano e cobrança” no site",
    );
    // An agent's page by its name, in its gender; a channel by its own.
    const agent = open("agent", why, { agentId: "a" });
    expect(openPageWords(pt, agent, offer, { screen: "Ada" }).button).toBe("Abrir a página da Ada");
    expect(openPageWords(pt, agent, offer, { screen: "Atlas" }).button).toBe("Abrir a página do Atlas");
    expect(openPageWords(en, agent, offer, { screen: "Ada" }).button).toBe("Open Ada's page");
    const channel = open("channel", why, { channelId: "c" });
    expect(openPageWords(en, channel, offer, { screen: "support" }).button).toBe("Open #support");
  });

  test("with no reason the button says it alone", () => {
    expect(openPageWords(pt, open("vault", " "), offer, { screen: "Cofre" }).lead).toBe("");
    expect(openPageWords(en, open("vault", ""), { body: "" }, { screen: "Vault" }).lead).toBe("");
    // The right hand's note on messages nobody answered: its words lead the card.
    const note = {
      body: "Your messages got no answer today.",
      meta: { bodyCode: "no_reply_mention_only", bodyParams: { agent: "Ada", channel: "support" } },
    };
    expect(openPageWords(en, open("agent", "", { agentId: "a" }), note, { screen: "Ada" }).lead).toContain(
      "Your messages in #support got no answer today.",
    );
  });
});

test("a package keeps a pair in place and cycles a larger team's portraits through the foreground", () => {
  expect(packageFan(0, 0).cards).toEqual([]);
  expect(packageFan(1, 0).cards).toEqual([{ index: 0, selected: true, angle: 0 }]);
  expect(packageFan(2, 1).cards.map((c) => c.index)).toEqual([0, 1]);
  for (const count of [2, 3, 4, 20]) {
    let current = 0;
    for (let i = 0; i < count; i++) {
      const { previous, next, cards } = packageFan(count, current);
      expect(cards.filter((c) => c.selected).map((c) => c.index)).toEqual([i]);
      expect(cards.map((c) => c.index)).toEqual(count === 2 ? [0, 1] : [previous, i, next]);
      expect(packageFan(count, next).previous).toBe(i);
      current = next;
    }
    expect(current).toBe(0);
  }
});

describe("an agent package's review", () => {
  const i18n = i18next.createInstance();
  void i18n.init({ lng: "en", resources, initAsync: false });
  const en = i18n.getFixedT("en") as unknown as TFunction;
  test("each routine says when it runs on its own: its days, its time on the zone's clock, and the zone", () => {
    expect(routineWhen(en, "en", { time: "09:00", timezone: "UTC", weekdays: ["MO", "FR"] })).toBe(
      "Mon, Fri\u00a009:00 (UTC)",
    );
    expect(routineWhen(en, "en", { time: "18:30", timezone: "America/Sao_Paulo", weekdays: [] })).toBe(
      "Every day\u00a018:30 (America/Sao_Paulo)",
    );
  });
  test("a skill's whole text is its body, then its files with their sizes", () => {
    const skill = {
      name: "pacing",
      description: "",
      body: "",
      files: [{ path: "refs/a.csv", size: 2048, script: false }],
    };
    expect(skillText("en", skill, "Keep cuts short.")).toBe("Keep cuts short.\n\nrefs/a.csv · 2 kB");
    expect(skillText("en", { ...skill, files: [] }, "Keep cuts short.")).toBe("Keep cuts short.");
  });
});
