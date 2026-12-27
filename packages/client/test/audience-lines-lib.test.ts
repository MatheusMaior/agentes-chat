import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { ApiError } from "../src/api/http";
import type { Agent, AgentSetupResult, ForeignMailbox, OrgRole, OrgSummary } from "../src/api/types";
import {
  agentsReach,
  audienceLines,
  audienceModeKey,
  audienceModeTextKey,
  audiencePatch,
  audienceSummary,
  audienceWithMe,
  callChannelOf,
  hiddenAgentIds,
  opensDetails,
  opensOthersPlan,
  planKeepsOut,
  planOwnerOnlyText,
  setupPlanOpens,
  setupPlanQuestion,
  startingAudience,
  startsDm,
  unavailableNotice,
  widenQuestion,
  writesDm,
} from "../src/lib/audience";
import { knownErrorText } from "../src/lib/errors";
import { agentWorkingIn, type StreamsState } from "../src/realtime/streams";

const role = (id: string, position: number, kind: OrgRole["kind"] = "custom") =>
  ({ id, name: id, kind, position, color: "amber", icon: "shield" }) as OrgRole;
const roles = [role("suporte", 1), role("produto", 0), role("everyone", 9, "everyone")];
const members = [{ userId: "u-heitor" }, { userId: "u-caio" }, { userId: "u-bia" }];
const agent = (extra: Partial<Agent>) => ({ id: "a-ada", ownerUserId: "u-heitor", ...extra }) as Agent;
const shown = (lines: ReturnType<typeof audienceLines>) =>
  lines.map((l) => (l.kind === "person" ? l.person.userId : l.kind === "role" ? l.role.id : `all:${l.role?.id}`));

describe("audienceLines", () => {
  test("everyone: one line, with the everyone role's mark", () => {
    expect(shown(audienceLines(agent({ audience: { mode: "everyone", userIds: [] } }), roles, members))).toEqual([
      "all:everyone",
    ]);
    expect(shown(audienceLines(agent({}), roles, members))).toEqual(["all:everyone"]);
  });

  test("only its owner: the owner; none without one", () => {
    const owner = { mode: "owner" as const, userIds: [] };
    expect(shown(audienceLines(agent({ audience: owner }), roles, members))).toEqual(["u-heitor"]);
    expect(shown(audienceLines(agent({ audience: owner, ownerUserId: null }), roles, members))).toEqual([]);
  });

  test("some people: roles top first, then the people, never the owner, only who we know", () => {
    const audience = {
      mode: "people" as const,
      userIds: ["u-heitor", "u-caio", "u-gone"],
      roleIds: ["suporte", "produto"],
    };
    expect(shown(audienceLines(agent({ audience }), roles, members))).toEqual(["produto", "suporte", "u-caio"]);
  });
});

describe("audiencePatch", () => {
  test("people and roles only when it answers some people", () => {
    expect(audiencePatch({ mode: "owner", userIds: ["u-caio"], roleIds: ["suporte"] })).toEqual({
      mode: "owner",
      userIds: [],
      roleIds: [],
      consultable: true,
    });
    expect(audiencePatch({ mode: "people", userIds: ["u-caio"], consultable: false })).toEqual({
      mode: "people",
      userIds: ["u-caio"],
      roleIds: [],
      consultable: false,
    });
  });
});

describe("agentWorkingIn", () => {
  test("the channel of a run thinking or writing, none when idle", () => {
    const state = {
      runs: {
        r1: { agentId: "a-ada", channelId: "c-old", status: "done", text: "" },
        r2: { agentId: "a-ada", channelId: "c-launch", status: "running", text: "" },
      },
    } as unknown as StreamsState;
    expect(agentWorkingIn(state, "a-ada")).toBe("c-launch");
    expect(agentWorkingIn(state, "a-theo")).toBeNull();
  });
});

describe("audienceWithMe", () => {
  const admin = { permissions: ["administrator", "manage_agents", "talk_to_agents"] } as unknown as OrgSummary;
  const member = { permissions: ["talk_to_agents"] } as unknown as OrgSummary;
  // As the server sends it to each: an administrator manages every agent (`canManage`), a member doesn't.
  const kept = agent({ canTalk: false, audience: { mode: "people", userIds: [], roleIds: ["suporte"] } });
  const managed = { ...kept, canManage: true };
  test("an admin it keeps out lets themselves in, its roles kept; a member outside can't", () => {
    expect(audienceWithMe(admin, managed, "u-caio")).toEqual({
      mode: "people",
      userIds: ["u-caio"],
      roleIds: ["suporte"],
    });
    expect(audienceWithMe(member, kept, "u-bia")).toBeNull();
    expect(audienceWithMe(admin, { ...managed, canTalk: true }, "u-caio")).toBeNull();
  });
  test("Edit agents alone doesn't let anyone into someone's private agent (ADR 0085 addendum)", () => {
    const keyHolder = { permissions: ["manage_agents", "talk_to_agents"] } as unknown as OrgSummary;
    // Its audience leaves them out, so the key doesn't reach it: the server says they don't manage it.
    expect(audienceWithMe(keyHolder, { ...kept, canManage: false }, "u-bia")).toBeNull();
    expect(audienceWithMe(keyHolder, kept, "u-bia")).toBeNull();
  });
  test("on someone else's plan an admin lets themselves in too, asked first; its owner isn't asked", () => {
    const onPlan = { ...managed, brain: { kind: "claude_code", account: "Claude Max" } as Agent["brain"] };
    const next = audienceWithMe(admin, onPlan, "u-caio");
    expect(next).toEqual({ mode: "people", userIds: ["u-caio"], roleIds: ["suporte"] });
    expect(next && opensOthersPlan(onPlan, next, "u-caio")).toBe(true);
    expect(opensOthersPlan(onPlan, { mode: "everyone", userIds: [], roleIds: [] }, "u-heitor")).toBe(false);
    expect(opensOthersPlan(kept, { mode: "everyone", userIds: [], roleIds: [] }, "u-caio")).toBe(false);
    expect(audienceWithMe(member, { ...onPlan, canManage: false }, "u-bia")).toBeNull();
    // No plan of anyone's thinks for it there (OpenCode's free tier on a computer nobody connected): nothing to ask.
    const free = { ...kept, brain: { kind: "opencode", model: null } as Agent["brain"] };
    expect(opensOthersPlan(free, { mode: "everyone", userIds: [], roleIds: [] }, "u-caio")).toBe(false);
  });
});

describe("widenQuestion", () => {
  const t = ((key: string, o?: Record<string, string>) =>
    `${key}${o ? JSON.stringify(o) : ""}`) as unknown as TFunction;
  const ada = { name: "Ada", brain: { kind: "claude_code" } as Agent["brain"] };
  const box = { accountId: "m1", address: "w@x.test", ownerName: "Walter" } as ForeignMailbox;
  test("nothing to ask, the mailboxes alone, or the plan with the mailboxes in one question", () => {
    expect(widenQuestion(t, ada, null, [])).toBeNull();
    expect(widenQuestion(t, ada, null, [box])?.title).toBe("reach.mailLossTitle");
    const plan = widenQuestion(t, ada, "Walter", []);
    expect(plan?.title).toBe('reach.planTitle{"owner":"Walter"}');
    expect(plan?.description).toContain('"plan":"aiAccounts.connect.claude_code"');
    const glm = { name: "Ada", brain: { kind: "claude_code", provider: "zai" } as Agent["brain"] };
    expect(widenQuestion(t, glm, "Walter", [])?.description).toContain('"plan":"Z.ai"');
    expect(widenQuestion(t, ada, "Walter", [box])?.description).toMatch(
      /^common\.joinSentences.*reach\.planOpen.*reach\.mailLoss/,
    );
  });
});

describe("setupPlanQuestion (Usar em outros agentes)", () => {
  const t = ((key: string, o?: Record<string, unknown>) =>
    `${key}${o ? JSON.stringify(o) : ""}`) as unknown as TFunction;
  const claude = { kind: "claude_code" as const, provider: null };
  const agents = new Map([
    ["a-1", { name: "Ada", ownerUserId: "u-joao" }],
    ["a-2", { name: "Atlas", ownerUserId: "u-joao" }],
    ["a-3", { name: "Lia", ownerUserId: "u-bia" }],
    ["a-4", { name: "Theo", ownerUserId: "u-bia" }],
  ]);
  const names: Record<string, string> = { "u-joao": "João", "u-bia": "Bia" };
  const results: AgentSetupResult[] = [
    { agentId: "a-1", status: "applied", opensPlan: true },
    { agentId: "a-2", status: "applied", opensPlan: true },
    { agentId: "a-3", status: "applied", opensPlan: true },
    { agentId: "a-4", status: "applied" },
  ];
  const opens = (ids: string[]) =>
    setupPlanOpens(
      results,
      ids,
      (id) => agents.get(id),
      (id) => names[id] ?? "",
    );

  test("none picked on someone else's plan: nothing to ask", () => {
    expect(opens(["a-4"])).toEqual([]);
    expect(setupPlanQuestion(t, claude, opens(["a-4"]))).toBeNull();
  });

  test("one owner: their plan, their agents in one line", () => {
    const q = setupPlanQuestion(t, claude, opens(["a-1", "a-2", "a-4"]));
    expect(q?.title).toBe('reach.planTitle{"owner":"João"}');
    expect(q?.description).toBe(
      'reach.planOpen{"name":"format.list{\\"names\\":[\\"Ada\\",\\"Atlas\\"]}","owner":"João","plan":"aiAccounts.connect.claude_code"}',
    );
  });

  test("several owners: all of them in the title, one line each", () => {
    const q = setupPlanQuestion(t, claude, opens(["a-1", "a-3"]));
    expect(q?.title).toBe('reach.plansTitle{"owners":"format.list{\\"names\\":[\\"João\\",\\"Bia\\"]}"}');
    const lines = q?.description.split("\n") ?? [];
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('"owner":"João"');
    expect(lines[1]).toContain('"owner":"Bia"');
  });
});

test("an agent's picture leads to its details unless it left the team or the viewer sees only its public card", () => {
  expect(opensDetails({})).toBe(true);
  expect(opensDetails({ seesDetails: true })).toBe(true);
  expect(opensDetails({ seesDetails: false })).toBe(false);
  expect(opensDetails({ former: "archived" })).toBe(false);
  expect(opensDetails(undefined)).toBe(false);
});

describe("agentsReach: whether a narrowed audience holds for agents too", () => {
  const owner = { mode: "owner" as const, userIds: [] };
  test("everyone talks to it: nothing to say", () => {
    expect(agentsReach({ mode: "everyone", userIds: [] }, true, "u-heitor")).toBeNull();
  });
  test("other agents still consult it unless switched off", () => {
    expect(agentsReach(owner, false, "u-heitor")).toBe("consulted");
    expect(agentsReach({ ...owner, consultable: false }, false, "u-heitor")).toBe("blocked");
    expect(agentsReach({ mode: "people", userIds: ["u-bia"] }, true, "u-heitor")).toBe("consulted");
  });
  test("on its owner's plan answering only its owner, nobody else, agents included", () => {
    expect(agentsReach(owner, true, "u-heitor")).toBe("plan");
    expect(agentsReach({ mode: "people", userIds: [] }, true, "u-heitor")).toBe("plan");
  });
});

describe("unavailableNotice (an agent I named won't answer me)", () => {
  const t = ((key: string, o?: Record<string, unknown>) =>
    `${key}${o ? JSON.stringify(o) : ""}`) as unknown as TFunction;
  const nobody = () => undefined;
  test("the channel's exception, the agent as the directory knows it, else the server's names: never its English", () => {
    expect(unavailableNotice(t, { code: "channel.agents_denied" }, undefined, nobody)).toBe(
      "channel.perms.agentsDenied",
    );
    const theo = { name: "Theo", audience: { mode: "people", userIds: ["u-a"], roleIds: [] } } as unknown as Agent;
    const known = unavailableNotice(t, { code: "audience.only" }, theo, (id) => (id === "u-a" ? "Ana" : undefined));
    expect(known).toStartWith('audience.notice.only{"name":"Theo"');
    expect(known).toContain("Ana");
    const sent = unavailableNotice(
      t,
      { code: "audience.only", params: { agentName: "Lia", names: ["Suporte"] } },
      undefined,
      nobody,
    );
    expect(sent).toStartWith('audience.notice.only{"name":"Lia","context":"female"');
    expect(sent).toContain("Suporte");
    expect(
      unavailableNotice(t, { code: "audience.nobody", params: { agentName: "Theo", names: [] } }, undefined, nobody),
    ).toBe('audience.notice.nobody{"name":"Theo"}');
  });

  test("a refusal past its audience says that check, even for an agent the directory knows answers me", () => {
    const theo = { name: "Theo", audience: { mode: "everyone", userIds: [], roleIds: [] } } as unknown as Agent;
    expect(unavailableNotice(t, { code: "audience.no_talk" }, theo, nobody)).toBe("audience.notice.noTalk");
    expect(unavailableNotice(t, { code: "audience.plan_owner_only" }, theo, nobody)).toBe(
      'audience.notice.planOwnerOnly{"name":"Theo"}',
    );
    const refused = new ApiError(403, "audience.plan_owner_only", "Lia thinks with a plan…", { agentName: "Lia" });
    expect(knownErrorText(t, refused)).toBe('audience.notice.planOwnerOnly{"name":"Lia","context":"female"}');
    expect(knownErrorText(t, new ApiError(403, "audience.no_talk", "Your roles…", {}))).toBe("audience.notice.noTalk");
    const noDm = new ApiError(403, "audience.no_dm", "Your roles don't include…", { agentName: "Theo" });
    expect(knownErrorText(t, noDm)).toBe('audience.notice.noDm{"name":"Theo"}');
  });

  test("its plan's refusal names the owner whose plan it is, the server's name or the directory's", () => {
    const named = { code: "audience.plan_owner_only", params: { agentName: "Theo", ownerName: "Bruno Lima" } };
    expect(unavailableNotice(t, named, undefined, nobody)).toBe('audience.plan.only{"name":"Theo","owner":"Bruno"}');
    const plan = { ownerUserId: "u-bruno", canOpen: false };
    const theo = {
      name: "Theo",
      ownerUserId: "u-bruno",
      canTalk: true,
      brain: { kind: "claude_code", model: null, planOwnerOnly: plan },
    } as unknown as Agent;
    const names = (id: string) => (id === "u-bruno" ? "Bruno Lima" : undefined);
    expect(planOwnerOnlyText(t, theo, names)).toBe('audience.plan.only{"name":"Theo","owner":"Bruno"}');
    // Someone else's plan given to it: who may change it, never a name that isn't whom it answers.
    expect(planOwnerOnlyText(t, { ...theo, ownerUserId: "u-other" }, names)).toBe(
      'audience.notice.planOwnerOnly{"name":"Theo"}',
    );
    expect(planOwnerOnlyText(t, { ...theo, canTalk: false }, names)).toBe("");
    expect(planKeepsOut({ ...theo, brain: { kind: "claude_code", model: null } })).toBeNull();
  });
});

describe("DMs with agents (`dm_agents`, ADR 0085 addendum of 2026-12-02)", () => {
  const theo = { id: "a-theo", canTalk: true } as Agent;
  const lodi = { id: "a-lodi", canTalk: true, builtin: "right_hand" } as Agent;
  const writer = { permissions: ["talk_to_agents", "dm_agents"] } as unknown as OrgSummary;
  const caller = { permissions: ["talk_to_agents"] } as unknown as OrgSummary;

  test("without it I write only to my right hand, and the other agents' empty DMs leave my lists", () => {
    expect([writesDm(writer, theo), writesDm(caller, theo), writesDm(caller, lodi)]).toEqual([true, false, true]);
    expect([startsDm(writer, theo), startsDm(caller, theo), startsDm(caller, lodi)]).toEqual([true, false, true]);
    expect([...hiddenAgentIds(caller, [theo, lodi])]).toEqual(["a-theo"]);
    expect([...hiddenAgentIds(writer, [theo, lodi])]).toEqual([]);
  });

  test("an owner and an administrator write to every agent, even where the server's list leaves the key out", () => {
    // A server from before the key lists `dm_agents` for nobody; it still lets an owner and an administrator write.
    const owner = { role: "owner", permissions: ["read", "talk_to_agents", "manage_roles"] } as unknown as OrgSummary;
    const admin = { role: "member", permissions: ["read", "administrator", "talk_to_agents"] } as unknown as OrgSummary;
    expect([writesDm(owner, theo), writesDm(admin, theo), writesDm(caller, theo)]).toEqual([true, true, false]);
    expect([startsDm(owner, theo), startsDm(admin, theo)]).toEqual([true, true]);
    expect([...hiddenAgentIds(owner, [theo, lodi])]).toEqual([]);
  });

  test("the channel to call it in: one I'm in first, else one I see, never one I don't", () => {
    const mine = [
      { id: "c-geral", name: "geral", isMember: false },
      { id: "c-produto", name: "produto", isMember: true },
    ] as unknown as Parameters<typeof callChannelOf>[1];
    expect(callChannelOf([{ id: "c-geral" }, { id: "c-produto" }], mine)?.name).toBe("produto");
    expect(callChannelOf([{ id: "c-oculto" }, { id: "c-geral" }], mine)?.name).toBe("geral");
    expect(callChannelOf([{ id: "c-oculto" }], mine)).toBeUndefined();
    expect(callChannelOf(undefined, mine)).toBeUndefined();
  });
});

describe("a personal workspace's audience words (ADR 0159)", () => {
  const t = ((key: string) => key) as unknown as TFunction;
  const personal = { mode: "personal" } as Pick<OrgSummary, "mode">;
  const team = { mode: "team" } as Pick<OrgSummary, "mode">;

  test("the choices' names and lines: plain in a personal one; the owner's reads the same; a team's as always", () => {
    expect(audienceModeKey(personal, "everyone")).toBe("audience.mode.everyonePersonal");
    expect(audienceModeKey(personal, "people")).toBe("audience.mode.peoplePersonal");
    expect(audienceModeKey(personal, "owner")).toBe("audience.mode.owner");
    expect(audienceModeKey(team, "everyone")).toBe("audience.mode.everyone");
    expect(audienceModeKey(undefined, "people")).toBe("audience.mode.people");
    expect(audienceModeTextKey(personal, "people")).toBe("audience.modeText.peoplePersonal");
    expect(audienceModeTextKey(team, "everyone")).toBe("audience.modeText.everyone");
  });

  test("the summary of everyone in its words", () => {
    const open = agent({ audience: { mode: "everyone", userIds: [] } });
    expect(
      audienceSummary(
        t,
        open,
        () => undefined,
        () => undefined,
        personal,
      ),
    ).toBe("audience.summary.everyonePersonal");
    expect(audienceSummary(t, open, () => undefined)).toBe("audience.summary.everyone");
  });
});

test("who talks to a card's agents until someone chooses: whom the card said, else whoever creates them and who asked", () => {
  const alone = { mode: "owner" as const, userIds: [], roleIds: [], consultable: false };
  expect(startingAudience({ forUserId: "u1" }, "u1")).toEqual(alone);
  expect(startingAudience({ forUserId: null }, "u1")).toEqual(alone);
  expect(startingAudience({ forUserId: "u2" }, "u1")).toEqual({ ...alone, mode: "people", userIds: ["u2"] });
  const said = { mode: "everyone" as const, userIds: [] };
  expect(startingAudience({ forUserId: "u2" }, "u1", said)).toEqual({ ...alone, mode: "everyone" });
});
