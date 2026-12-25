import { describe, expect, test } from "bun:test";
import type { AgentAction, Message, Proposal } from "@agenteschat/client";
import type { TeamWeekCard, TeamWeekRow } from "@agenteschat/client/lib/team-week";
import { LODI_ID, withRightHand } from "../../../web/test/fake-api";
import {
  ADA_ID,
  asked,
  type FakeState,
  GENERAL_ID,
  ORG_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  settle,
  show,
  words,
} from "../render";

const { SettingsProposals } = await import("../../src/features/right-hand/SettingsCard");
const { TeamWeek } = await import("../../src/features/right-hand/TeamWeekCard");

const at = new Date().toISOString();
const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: "p1",
  agentId: ADA_ID,
  proposedByAgentId: LODI_ID,
  target: { type: "agent_settings", agentId: ADA_ID },
  settings: [{ field: "budget", from: 10_000_000_000, to: 20_000_000_000 }],
  undoActionId: null,
  title: "Change Ada's settings",
  why: "Ada ran out twice this week.",
  evidence: [],
  before: "",
  after: "",
  status: "pending",
  stale: false,
  canDecide: true,
  decider: { type: "admins" },
  createdAt: at,
  decidedBy: null,
  decidedByAgent: null,
  review: null,
  reviewed: false,
  undoable: false,
  undoneBy: null,
  undoneAt: null,
  decidedAt: null,
  ...over,
});
/** What the agent's review decided. */
const reviewed = (over: Partial<Proposal> = {}) =>
  proposal({
    status: "accepted",
    reviewed: true,
    decidedByAgent: { agentId: LODI_ID, name: "Lodi" },
    review: "Ada's owner asked for it.",
    reviewLocale: "en",
    undoable: true,
    decidedAt: at,
    ...over,
  });
const leftOut = (over: Partial<Proposal> = {}) => reviewed({ status: "refused", undoable: false, ...over });
/** The receipt of a change the person already took back from it. */
const takenBack = { id: "a1", kind: "agent.updated", agentId: LODI_ID, undoneAt: at } as unknown as AgentAction;

const message = (actionCard: object, over: Partial<Message> = {}): Message => ({
  id: "m-card",
  channelId: GENERAL_ID,
  threadId: null,
  author: { type: "agent", id: LODI_ID },
  body: "Here it is",
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: at,
  meta: { actionCard } as Message["meta"],
  ...over,
});
const withProposal = (...proposals: Proposal[]) => Object.assign(withRightHand(seedState()), { proposals });
const offered = (name: string | RegExp) => pressable(name) !== null;

/** How a change ended, on either card: its words, and the one thing its reader may still do. */
const why = "Ada's owner asked for it.";
const ENDINGS: [string, Proposal, AgentAction[], string[], string[]][] = [
  ["under review", proposal(), [], ["Reviewing…"], []],
  ["applied", reviewed(), [], ["Applied by Lodi", why], ["Undo"]],
  ["applied, not theirs to undo", reviewed({ undoable: false }), [], ["Applied by Lodi", why], []],
  ["left out", leftOut({ applicable: true }), [], ["Left out by Lodi", why], ["Make the change"]],
  ["left out, not theirs to make", leftOut(), [], ["Left out by Lodi", why], []],
  ["already undone from its receipt", reviewed({ undoActionId: "a1" }), [takenBack], ["Undone"], []],
];
const decides = () => ["Undo", "Make the change", "Apply", "Approve", "Ask an admin"].filter(offered);

describe("a change to a teammate's settings", () => {
  // Its right hand looked at it for them and passed it on: the change keeps its card however it ends.
  const delegate = { agentId: LODI_ID, forUserId: "u-walter", state: "passed", at };
  const card = (actions: AgentAction[] = []) => (
    <SettingsProposals message={message({ kind: "settings_proposal", proposalIds: ["p1"], delegate }, { actions })} />
  );

  test.each(ENDINGS)("%s: it says so, and offers only what its reader may do", async (_, p, actions, said, left) => {
    await show(card(actions), { state: withProposal(p) });
    expect(words()).toContain("Monthly budget$10.00$20.00");
    expect(said.filter((part) => !words().includes(part))).toEqual([]);
    expect(decides()).toEqual(left);
  });

  test("Undo and Make the change act on that change", async () => {
    const undone = await show(card(), { state: withProposal(reviewed()) });
    await press("Undo");
    expect(asked(undone.state, "proposals.undo")).toEqual([[ORG_ID, "p1"]]);
    const made = await show(card(), { state: withProposal(leftOut({ applicable: true })) });
    await press("Make the change");
    expect(asked(made.state, "proposals.accept").map((args) => args[1])).toEqual(["p1"]);
  });
});

describe("the week's card", () => {
  const routine: TeamWeekRow = {
    id: "routine",
    kind: "routine",
    agentId: ADA_ID,
    channelId: "dm",
    dm: true,
    text: "Send the day's summary",
    count: 3,
    hour: 18,
  };
  const questions: TeamWeekRow = { id: "questions", kind: "unanswered", channelId: GENERAL_ID, count: 4 };
  const stuck: TeamWeekRow = {
    id: "stuck",
    kind: "stuck",
    agentId: ADA_ID,
    channelId: GENERAL_ID,
    dm: false,
    code: "computer",
    count: 2,
    held: false,
  };
  const fix: TeamWeekRow = { id: "fix", kind: "retire", agentId: ADA_ID, proposalId: "p1" };
  const number: TeamWeekRow = {
    id: "kpi",
    kind: "kpi",
    kpiId: "k1",
    name: "Sales",
    value: 12,
    before: 10,
    change: 20,
    higherIsBetter: true,
    place: null,
  };
  const week = (rows: TeamWeekRow[], over: Partial<TeamWeekCard> = {}, extra: Partial<Message> = {}) => (
    <TeamWeek
      message={message(
        {
          kind: "team_week",
          forUserId: "u-walter",
          from: "2026-10-30",
          to: "2026-11-06",
          timezone: "UTC",
          stats: { done: 0, stuck: 0, waiting: 0, spentNanoUsd: 0, budgetNanoUsd: 0 },
          worked: [],
          rows,
          proposalIds: ["p1"],
          done: {},
          dismissedAt: null,
          ...over,
        } satisfies TeamWeekCard,
        extra,
      )}
    />
  );
  const acts = (state: FakeState) => asked(state, "orgs.actOnTeamWeek").map((args) => args[2]);

  const makesRoutine = /^A routine every day/;
  const asksAgent = /^An agent for the questions/;
  const applies = /^Apply/;

  test("its one button applies the rows still marked, and no other: it goes once none is", async () => {
    const rows = [routine, questions, stuck, fix, number];
    const { state } = await show(week(rows), { state: withProposal(proposal()) });
    // A fix is its review's to apply, what stopped is opened, a number is read: none of them is there to mark.
    expect(on().getAllByRole("checkbox").length).toBe(2);
    await press("Apply 2 suggestions");
    expect(acts(state).map((act) => (act as { rowId: string }).rowId)).toEqual(["routine", "questions"]);
    const one = await show(week(rows), { state: withProposal(proposal()) });
    await press(asksAgent);
    await press("Apply it");
    expect(acts(one.state)).toEqual([expect.objectContaining({ rowId: "routine" })]);
    await press(makesRoutine);
    expect([offered(applies), offered("Not now")]).toEqual([false, true]);
    expect(asked(one.state, "proposals.accept")).toEqual([]);
    expect(phone.opened).toEqual([]);
  });

  test("Not now puts it away while there is something to put away", async () => {
    const { state } = await show(week([stuck]), { state: withProposal() });
    await press("Not now");
    expect(acts(state)).toEqual([{ dismiss: true }]);
    await show(week([number, fix]), { state: withProposal(proposal()) });
    expect([offered(applies), offered("Not now")]).toEqual([false, false]);
    await show(week([routine], { dismissedAt: at }), { state: withProposal() });
    expect([offered(applies), offered("Not now")]).toEqual([false, false]);
  });

  test.each(ENDINGS)(
    "a fix of its own, %s: it says so, and offers only what its reader may do",
    async (_, ...ending) => {
      const [p, actions, said, left] = ending;
      await show(week([fix], {}, { actions }), { state: withProposal(p) });
      expect(words()).toContain("Archive");
      expect(said.filter((part) => !words().includes(part))).toEqual([]);
      expect(decides()).toEqual(left);
    },
  );

  test("a suggestion put away or overtaken says which, with nothing left to do on it", async () => {
    const skipped = { fix: { byUserId: "u-walter", at }, questions: { byUserId: "u-walter", at } };
    await show(week([fix, questions], { skipped }), { state: withProposal(reviewed()) });
    expect(words().match(/Dismissed/g)).toHaveLength(2);
    expect(decides()).toEqual([]);
    await show(week([fix]), { state: withProposal(proposal({ stale: true })) });
    expect(words()).toContain("No longer applies");
  });

  test("one unmarked can be dismissed alone, once, and nothing else is pressed while that is on its way", async () => {
    let answer = () => {};
    const { state } = await show(week([routine, questions]), {
      state: withProposal(),
      server: (api) => {
        const { actOnTeamWeek } = api.orgs;
        api.orgs.actOnTeamWeek = async (...args) => {
          await actOnTeamWeek(...args);
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
        };
      },
    });
    expect(offered("Dismiss")).toBe(false);
    await press(makesRoutine);
    expect(offered("Dismiss")).toBe(false);
    await press(asksAgent);
    await press("Dismiss");
    expect(acts(state)).toEqual([{ rowId: "questions", skip: true }]);
    expect([offered("Dismiss"), offered("Not now")]).toEqual([false, false]);
    answer();
    await settle();
    expect(offered("Not now")).toBe(true);
    // The marks hold still while the button applies them.
    await press(makesRoutine);
    await press(applies);
    expect(acts(state).at(-1)).toEqual(expect.objectContaining({ rowId: "routine" }));
    expect([offered(makesRoutine), offered(asksAgent), offered(applies)]).toEqual([false, false, false]);
  });
});
