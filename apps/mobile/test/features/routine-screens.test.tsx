import { expect, test } from "bun:test";
import type { AgentProposalCard, ApiClient, MailAccount, Routine, RoutineRun } from "@agenteschat/client";
import { fakeMailOf } from "../../../web/test/fake-api";
import { ADA_ID, ATLAS_ID, asked, controls, field, on, press, seedState, show, type, words } from "../render";

const { AgentPickScreen } = await import("../../src/features/dashboards/AgentPickScreen");
const { AgentProposalView } = await import("../../src/features/agents/ProposalCard");
const { RoutineForm } = await import("../../src/features/routines/RoutineForm");
const { RoutineScreen } = await import("../../src/features/routines/RoutineScreen");
const { PickerHost } = await import("../../src/features/shared/PickerSheet");

/** The workspace's one routine is Ada's, as this says. */
const routineIs =
  (over: Partial<Routine>, more: (api: ApiClient) => Partial<ApiClient["routines"]> = () => ({})) =>
  (api: ApiClient) => {
    const { list } = api.routines;
    const one = async (org: string) =>
      (await list(org)).slice(0, 1).map((r) => ({ ...r, agentId: ADA_ID, name: "Digest", ...over, id: "rt" }));
    api.routines = { ...api.routines, list: one, ...more(api) };
  };

/** The workspace, where Ada answers only her owner: the reader sets up her routines, and may not talk to her. */
const adaIsPrivate = () => {
  const state = seedState();
  for (const agent of state.agents)
    if (agent.id === ADA_ID) agent.audience = { mode: "owner", userIds: [], roleIds: [] };
  return state;
};

test("a routine is made, copied or kept from a proposal only for an agent that answers who does it", async () => {
  const choices = async (editId: string | null) => {
    const state = adaIsPrivate();
    const form = (
      <>
        <RoutineForm editId={editId} />
        <AgentPickScreen />
      </>
    );
    await show(form, { state, server: routineIs({}) });
    await press("Who does it");
    return controls().flatMap((name) => name.match(/^(\w+), .* · No connected apps/)?.[1] ?? []);
  };
  expect(await choices(null)).toEqual(["Atlas"]);
  // The one it already has stays, whoever edits it.
  expect(await choices("rt")).toEqual(["Ada", "Atlas"]);

  const menu = async (state = seedState(), over: Partial<Routine> = {}) => {
    await show(<RoutineScreen id="rt" />, { state, server: routineIs(over) });
    await press("More actions: Digest");
    return controls();
  };
  expect(await menu()).toContain("Duplicate");
  expect(await menu(adaIsPrivate())).toEqual(expect.arrayContaining(["Edit"]));
  expect(controls()).not.toContain("Duplicate");

  const card: AgentProposalCard = {
    kind: "agent_proposal",
    forUserId: "u-joao",
    params: {
      draft: {
        name: "Ada",
        handle: "ada",
        role: "",
        instructions: "",
        appearance: null,
        channelIds: [],
        access: [],
        ai: { kind: "model" } as never,
        routine: { name: "Morning digest" } as never,
      },
      why: "",
    },
    state: "created",
    agentId: ADA_ID,
    decidedByUserId: "u-joao",
    decidedAt: new Date().toISOString(),
    expiresAt: new Date().toISOString(),
  };
  const kept = async (state = seedState(), decidedByUserId = "u-joao") => {
    const now = { ...card, decidedByUserId };
    await show(<AgentProposalView messageId="m" proposerId={ATLAS_ID} card={now} />, { state });
    return controls().filter((name) => name.includes("Morning digest"));
  };
  expect(await kept()).toHaveLength(1);
  expect(await kept(adaIsPrivate())).toEqual([]);
  // Who made the agent keeps the way to its routine, whoever it answers.
  expect(await kept(adaIsPrivate(), "u-walter")).toHaveLength(1);
});

test("each Vault key a routine's commands use is taken out alone, only by who changes the routine", async () => {
  const ownActions = ["SLACK_SEND_MESSAGE", "vault:DEPLOY", "vault:STAGING"];
  const state = seedState();
  await show(<RoutineScreen id="rt" />, { state, server: routineIs({ ownActions }) });
  expect(words()).toContain("Vault keys it uses");
  await press("DEPLOY");
  const left = ["SLACK_SEND_MESSAGE", "vault:STAGING"];
  expect(asked(state, "routines.update")).toEqual([["rt", { ownActions: left }]]);
  await show(<RoutineScreen id="rt" />, { server: routineIs({ ownActions, canManage: false }) });
  expect(words()).toContain("DEPLOY");
  const own = controls().filter((name) => /DEPLOY|STAGING|Slack/.test(name));
  expect(own.map((name) => name.endsWith("(off)"))).toEqual([true, true, true]);
});

test("a routine's model is picked from its agent's AI by who changes it, and only read by anyone else", async () => {
  const state = seedState();
  const sent: unknown[] = [];
  const server = (over: Partial<Routine>) =>
    routineIs(over, ({ routines }) => ({
      model: async () => ({
        brain: "model",
        agentModel: "claude-opus-5-5",
        options: [],
        provider: "anthropic",
        endpointKey: null,
      }),
      update: async (org, id, patch) => {
        sent.push(patch);
        return routines.update(org, id, patch);
      },
    }));
  const screenOf = (
    <>
      <RoutineScreen id="rt" />
      <PickerHost />
    </>
  );
  await show(screenOf, { state, server: server({ model: null }) });
  await press("Same as Ada");
  await press(/^Claude Haiku 5\.5/);
  expect(sent).toEqual([{ model: "claude-haiku-5-5" }]);
  await show(screenOf, { server: server({ model: { value: "haiku", label: "Haiku" }, canManage: false }) });
  expect(words()).toContain("Haiku");
  expect(controls().filter((name) => name === "Haiku")).toEqual([]);
});

test("a service's own signing secret is pasted hidden, and never shown back", async () => {
  const state = seedState();
  const trigger = {
    type: "webhook",
    url: null,
    signed: false,
    methods: ["POST"],
    groupBy: null,
    trusted: false,
  } as const;
  const sent: unknown[] = [];
  const server = routineIs({ trigger: { ...trigger, methods: ["POST"] } }, ({ routines }) => ({
    newHookSecret: (...args) => {
      sent.push(args[2]);
      return routines.newHookSecret(...args);
    },
  }));
  await show(<RoutineScreen id="rt" />, { state, server });
  await press("Use the service's secret");
  await type("The service's signing secret", " whsec-example ");
  expect(field("The service's signing secret").type).toBe("password");
  await press("Save");
  expect(sent).toEqual(["whsec-example"]);
  // Saved: the form is gone, and the secret with it.
  expect(on().queryAllByLabelText("The service's signing secret").length).toBe(0);
  expect(words()).not.toContain("whsec-example");
});

test("a webhook run opens the calls it answered, for who changes the routine", async () => {
  const call = {
    n: 1,
    at: new Date().toISOString(),
    method: "POST",
    headers: {},
    bytes: 12,
    cut: false,
    binary: false,
    test: false,
  };
  const ran: RoutineRun = {
    id: "run-1",
    at: call.at,
    status: "reported",
    code: null,
    summary: "Filed it",
    brain: null,
    link: null,
    finishedAt: call.at,
  };
  const calls = [{ ...call, body: '{"invoice":7}' }];
  const read: unknown[] = [];
  const of = (canManage: boolean) =>
    routineIs({ canManage }, () => ({
      runs: async () => [{ ...ran, calls: 1 }],
      runCalls: async (_org, _id, runId) => {
        read.push(runId);
        return calls;
      },
    }));
  await show(<RoutineScreen id="rt" />, { server: of(true) });
  expect(read).toEqual([]);
  await press("Calls (1)");
  expect(read).toEqual(["run-1"]);
  expect(words()).toContain("invoice");
  await show(<RoutineScreen id="rt" />, { server: of(false) });
  expect(words()).toContain("Filed it");
  expect(controls().filter((name) => name.startsWith("Calls"))).toEqual([]);
});

test("a routine that watches a mailbox its reader isn't given says so, with no address", async () => {
  const trigger = { type: "email", accountId: "someone-elses", folder: "INBOX", filter: {} } as const;
  const server = routineIs({ trigger }, (api) => {
    const mine = { id: "mine", address: "ana@example.com" } as MailAccount;
    fakeMailOf.get(api)?.accounts.push(mine);
    return {};
  });
  await show(<RoutineForm editId="rt" />, { server });
  await press("When");
  expect(controls()).toContain("Mailbox, A mailbox (off)");
});
