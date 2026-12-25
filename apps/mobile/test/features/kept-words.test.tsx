import { expect, test } from "bun:test";
import {
  type AgentQuestion,
  type ApiClient,
  type BrowserHandoff,
  type JoinRequest,
  type MissionReview,
  useSkills,
  type Widget,
} from "@agenteschat/client";
import type { ReactNode } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { fakeBrowserOf, fakeDashboardsOf } from "../../../web/test/fake-api";
import { flickDown } from "../native";
import { ADA_ID, asked, ENG_ID, type FakeState, field, ORG_ID, press, seedState, show, type } from "../render";
import { approval, mission as planOf } from "./fixtures";

const { ApprovalSheet } = await import("../../src/features/approvals/ApprovalSheet");
const { ChoicesCard } = await import("../../src/features/blocks/ChoicesCard");
const { HandoffCard } = await import("../../src/features/browser/HandoffCard");
const { QuestionCard } = await import("../../src/features/chat/cards");
const { WidgetScreen } = await import("../../src/features/dashboards/WidgetScreen");
const { JoinRequestsScreen } = await import("../../src/features/members/JoinRequestsScreen");
const { PlanCard, ReviewCardView } = await import("../../src/features/missions/cards");
const { RemindSheet } = await import("../../src/features/reminders/RemindSheet");
const { ReportProblemSheet } = await import("../../src/features/report/ReportProblemSheet");
const { SkillScreen } = await import("../../src/features/settings/SkillsScreen");
const { PromptForm } = await import("../../src/features/shared/PromptForm");
const { SheetHostProvider } = await import("../../src/features/shared/SheetHost");

const nina: JoinRequest = {
  id: "nina",
  name: "Nina",
  email: "nina@example.com",
  note: null,
  verified: true,
  link: null,
  createdAt: "2026-01-05T12:00:00.000Z",
  expiresAt: "2036-01-05T12:00:00.000Z",
};
const review = { id: "r1", missionId: "ms1", title: "The plan", summary: "", status: "pending" } as MissionReview;
const mission = { id: "ms1", agentId: ADA_ID, canAct: true } as never;
const plan = planOf({ id: "ms1", agentId: ADA_ID, status: "proposed" });
const question: AgentQuestion = {
  id: "q1",
  agentId: ADA_ID,
  channelId: ENG_ID,
  threadId: null,
  messageId: null,
  text: "Which color?",
  choices: null,
  status: "open",
  answer: null,
  answeredByUserId: null,
};
const handoff: BrowserHandoff = {
  id: "h1",
  agentId: ADA_ID,
  runId: null,
  machineId: "machine-1",
  kind: "ask",
  instructions: "Sign in to the shop",
  status: "pending",
  requestedForUserId: null,
  controllerUserId: null,
  note: null,
  expiresAt: null,
  createdAt: "2026-01-05T12:00:00.000Z",
  resolvedAt: null,
};
const nothing = () => {};
const WrittenSkill = () => {
  const mine = useSkills(ORG_ID).data?.find((skill) => skill.source === "manual");
  return mine ? <SkillScreen id={mine.id} /> : null;
};

/** Where words are typed, how a person gets to the field, its name, what sends them, and the call that takes them. */
const PLACES: [
  string,
  ReactNode,
  () => Promise<unknown>,
  string | RegExp,
  string | RegExp | (() => Promise<unknown>),
  string,
][] = [
  [
    "why an approval is declined",
    <ApprovalSheet key="" id="ask" refuse onClose={nothing} />,
    async () => {},
    /./,
    "Refuse",
    "approvals.refuse",
  ],
  [
    "why a request to join is denied",
    <JoinRequestsScreen key="" />,
    () => press("Refuse"),
    /^Refuse/,
    "Refuse",
    "joinRequests.deny",
  ],
  [
    "the note on a problem report",
    <ReportProblemSheet key="" place="settings" onClose={nothing} />,
    async () => {},
    /^What happened/,
    "Send",
    "system.sendProblemReport",
  ],
  [
    "a reminder",
    <RemindSheet key="" channelId={ENG_ID} threadId={null} />,
    async () => {},
    "Remind you of what?",
    /^In 1 hour/,
    "reminders.create",
  ],
  [
    "a reminder at a time one picks",
    <RemindSheet key="" channelId={ENG_ID} threadId={null} />,
    async () => {},
    "Remind you of what?",
    async () => {
      await press(/^Pick/);
      await press("Remind me at this time");
    },
    "reminders.create",
  ],
  [
    "an answer in words to an agent's question",
    <QuestionCard key="" question={question} />,
    () => press("Answer"),
    /./,
    "Send",
    "questions.answer",
  ],
  [
    "another answer to an agent's choices",
    <ChoicesCard key="" id="card-1" />,
    () => press(/^Another answer/),
    /./,
    "Send",
    "artifacts.answerChoices",
  ],
  [
    "what to change in a mission's plan",
    <PlanCard key="" missionId="ms1" goal="" />,
    () => press(/^Change/),
    /./,
    "Send",
    "missions.message",
  ],
  [
    "why one can't help in an agent's browser now",
    <HandoffCard key="" handoff={handoff} />,
    () => press("Not now"),
    /./,
    "Send",
    "browser.failed",
  ],
  [
    "what to change in a mission's work",
    <ReviewCardView key="" review={review} mission={mission} />,
    () => press("Ask for changes"),
    /./,
    /^Send/,
    "missions.review",
  ],
  ["what Lodi should change in a skill", <WrittenSkill key="" />, async () => {}, "Ask Lodi", "Ask", "skills.propose"],
  [
    "what to change in a widget",
    <WidgetScreen key="" id="w1" />,
    async () => {},
    "Ask for a change",
    "Send",
    "dashboards.askWidgetChange",
  ],
];

/** The same skill each time a test opens its page: the server's made-up ones are new on every `show`. */
let skills: ApiClient["skills"] | undefined;
const calls: FakeState["calls"] = [];

const open = (ui: ReactNode, state: FakeState) =>
  show(<SheetHostProvider>{ui}</SheetHostProvider>, {
    state,
    server: (api) => {
      const boards = fakeDashboardsOf.get(api);
      boards?.addWidget(boards.addBoard({ id: "b1" }).id, { id: "w1", agentId: ADA_ID } as Partial<Widget>);
      fakeBrowserOf.get(api)?.handoffs.set(handoff.id, { ...handoff });
      skills ??= api.skills;
      api.skills = skills;
      const took = (method: string, answer: unknown) =>
        (async (...args: unknown[]) => {
          state.calls.push({ method, args } as never);
          return answer;
        }) as never;
      if (api.missions) {
        api.missions.review = took("missions.review", review);
        api.missions.message = took("missions.message", { delivered: true });
        api.missions.get = async () => plan;
      }
      api.questions.answer = took("questions.answer", { ...question, status: "answered" });
      Object.assign(api.artifacts, {
        get: async () => ({
          id: "card-1",
          title: "Color",
          createdBy: { type: "agent", id: ADA_ID },
          content: { kind: "choices", questions: [{ question: "Which color?", options: [{ label: "Blue" }] }] },
        }),
        answerChoices: took("artifacts.answerChoices", null),
      });
      api.reminders = { ...api.reminders, create: took("reminders.create", { id: "rem1" }) } as typeof api.reminders;
    },
  });

test.each(PLACES)(
  "%s: closed before it was sent, it is there on opening again, and gone once sent",
  async (_, ui, reach, name, send, method) => {
    calls.length = 0;
    const openAgain = async () => {
      const state = seedState({ calls, joinRequests: [nina], approvals: [approval({ id: "ask", agentId: ADA_ID })] });
      await open(ui, state);
      await reach();
      return state;
    };
    await openAgain();
    expect(field(name).value).toBe("");
    await type(name, "Not the blue one");
    const state = await openAgain();
    expect(field(name).value).toBe("Not the blue one");
    await (typeof send === "function" ? send() : press(send));
    expect(JSON.stringify(asked(state, method))).toContain("Not the blue one");
    await openAgain();
    expect(field(name).value).toBe("");
  },
);

/** Words the server never took: still in a question's own sheet, and there again once a sheet that closed is reopened. */
test.each([
  ["an agent's question", <QuestionCard key="" question={question} />, "Answer", true],
  ["a request for help in an agent's browser", <HandoffCard key="" handoff={handoff} />, "Not now", false],
])("words for %s that didn't go are there to send again, for who wrote them alone", async (_, ui, reach, stays) => {
  const down = async () => {
    throw new Error("down");
  };
  const openDown = async (user?: { id: string }) => {
    const state = seedState();
    if (state.me && user) Object.assign(state.me.user, user);
    await show(<SheetHostProvider>{ui}</SheetHostProvider>, {
      state,
      server: (api) => {
        fakeBrowserOf.get(api)?.handoffs.set(handoff.id, { ...handoff });
        api.questions.answer = down;
        api.browser.failed = down;
      },
    });
    await press(reach);
  };
  await openDown();
  await type(/./, "After lunch");
  await press("Send");
  if (stays) {
    expect(field(/./).value).toBe("After lunch");
    await act(async () => flickDown());
  }
  await press(reach);
  expect(field(/./).value).toBe("After lunch");
  await openDown({ id: "u-joao" });
  expect(field(/./).value).toBe("");
});

test("an answer that didn't go is kept, and one name typed in a sheet never is", async () => {
  let goes = false;
  const answer = (keep?: string) => (
    <PromptForm title="Color?" placeholder="" submitLabel="Send" onSubmit={() => goes} {...(keep ? { keep } : {})} />
  );
  await show(answer("color"));
  await type("Color?", "Blue");
  await press("Send");
  await show(answer("color"));
  expect(field("Color?").value).toBe("Blue");
  goes = true;
  await press("Send");
  await show(answer("color"));
  expect(field("Color?").value).toBe("");
  await show(answer());
  await type("Color?", "Blue");
  await show(answer());
  expect(field("Color?").value).toBe("");
});
