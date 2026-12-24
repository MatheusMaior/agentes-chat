import { expect, test } from "bun:test";
import { type Actor, type ApiClient, ApiError, useChannels } from "@agenteschat/client";
import { type ReactNode, useState } from "react";
import {
  ADA_ID,
  asked,
  controls,
  ENG_ID,
  field,
  meWithRole,
  ORG_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  show,
  type,
  words,
} from "../render";

const { ChatScreen } = await import("../../src/features/chat/ChatScreen");
const { IssueScreen } = await import("../../src/features/issues/IssueScreen");
const { NewIssueForm } = await import("../../src/features/issues/NewIssueForm");
const { TaskPickScreen } = await import("../../src/features/issues/TaskPickScreen");
const { WikiNewSheet, WikiWriteScreen } = await import("../../src/features/wiki/WikiWrite");
const { WhoSeesScreen } = await import("../../src/features/shared/WhoSees");

/** A task's screen, its pushed pick opened over it by this button (a row only sends there) and closed by it again. */
function Pushing({ children }: { children: ReactNode }) {
  const [picking, setPicking] = useState(false);
  return (
    <>
      {children}
      <button type="button" onClick={() => setPicking(!picking)}>
        the pushed screen
      </button>
      {picking ? <TaskPickScreen /> : null}
    </>
  );
}
const NewTask = () => (
  <Pushing>
    <NewIssueForm />
  </Pushing>
);
async function pick(row: string, option: string) {
  await press(row);
  await press("the pushed screen");
  await press(option);
  await press("the pushed screen");
}
/** A method of the tasks and what it was sent. */
type Sent = [method: string, ...sent: unknown[]];
/** What the tasks' methods were sent, by method; `ask` answers for the agent asked to start. */
const recorded = (ask?: () => Promise<never>) => {
  const sent: Sent[] = [];
  const server = (api: ApiClient) => {
    const { askAgent, create, setAudience, update } = api.issues;
    api.issues = {
      ...api.issues,
      create: async (org, input) => {
        sent.push(["create", input.title, input.audience, input.assignees]);
        return create(org, input);
      },
      setAudience: async (org, id, audience) => {
        sent.push(["audience", audience]);
        return setAudience(org, id, audience);
      },
      askAgent: async (org, id, agentId) => {
        sent.push(["ask", agentId]);
        return ask ? ask() : askAgent(org, id, agentId);
      },
      update: async (org, id, patch) => {
        sent.push(["update", patch]);
        return update(org, id, patch);
      },
    };
  };
  return { sent, server };
};

test("a new task goes out for whom its picker says, and one that is limited says so on its screen", async () => {
  const { sent, server } = recorded();
  await show(<NewTask />, { server });
  await type("Title", "Close the month");
  await pick("Who sees it", "Only me");
  expect(phone.opened).toEqual(["/issues/pick"]);
  expect(pressable("Who sees it, Only me")).not.toBeNull();
  await press("Create");
  expect(sent).toEqual([["create", "Close the month", { mode: "people", userIds: ["u-walter"] }, []]]);

  const limited = (api: ApiClient) => {
    const { get } = api.issues;
    const audience = { mode: "people" as const, userIds: ["u-walter"], channelId: null };
    api.issues = { ...api.issues, get: async (org, id) => ({ ...(await get(org, id)), audience }) };
  };
  await show(<IssueScreen number={129} />);
  expect(controls().filter((name) => name.startsWith("Who sees it"))).toEqual([]);
  await show(<IssueScreen number={129} />, { server: limited });
  await press(/^Who sees it/);
  expect(phone.opened).toEqual([{ pathname: "/who-sees", params: { number: 129 } }]);
});
test("who sees a task is changed on its own screen", async () => {
  const { sent, server } = recorded();
  await show(<WhoSeesScreen number={129} />, { server });
  await press("Specific people");
  await press("João");
  await press("Save");
  expect(sent).toEqual([["audience", { mode: "people", userIds: ["u-walter", "u-joao"] }]]);
  expect(phone.back).toBe(1);
});

test("an agent that can't start on a task says why, and is asked again: a new task's and one it is given later", async () => {
  const { sent, server } = recorded(async () => {
    throw new ApiError(409, "no_ai", "Ada has no AI");
  });
  await show(<NewTask />, { server });
  await type("Title", "Close the month");
  await pick("Nobody", "Ada");
  await press("Create");
  const ask: Sent = ["ask", ADA_ID];
  /** The agent that couldn't start stays the task's, with whoever has it already. */
  const kept = (...others: Actor[]): Sent => ["update", { assignees: [{ type: "agent", id: ADA_ID }, ...others] }];
  expect(sent).toEqual([["create", "Close the month", { mode: "everyone" }, []], ask, kept()]);
  const alert = () => on().getByRole("alertdialog").getAttribute("aria-label");
  expect(alert()).toBe("Task #133 created, but Ada didn't start.");
  expect(words()).toContain("Ada has no AI");
  await press("Ask again");
  expect(sent.slice(1)).toEqual([ask, kept(), ask, kept()]);

  sent.length = 0;
  const task = (
    <Pushing>
      <IssueScreen number={130} />
    </Pushing>
  );
  await show(task, { server });
  await press("Assignee: João");
  await press("the pushed screen");
  await press("Ada");
  expect(alert()).toBe("Ada didn't start.");
  await press("Ask again");
  const joao: Actor = { type: "person", id: "u-joao" };
  expect(sent).toEqual([ask, kept(joao), ask, kept(joao)]);
});

/** #eng opened from the list of channels, already here. */
function Eng() {
  return useChannels(ORG_ID).data ? <ChatScreen channelId={ENG_ID} /> : null;
}
test("an administrator reads a channel they aren't in, and joins it from where they would write", async () => {
  const state = () => {
    const now = seedState();
    for (const c of now.channels) if (c.id === ENG_ID) Object.assign(c, { isMember: false, seenAsAdmin: true });
    return now;
  };
  const reading = state();
  await show(<Eng />, { state: reading });
  expect(words()).toContain("Achei a causa");
  expect(words()).toContain("You're not in this channel. Administrators can read it.");
  expect(on().queryAllByRole("textbox")).toEqual([]);
  await press("Join the channel");

  expect(reading.calls.filter((c) => c.method === "chat.join")).toHaveLength(1);
  // Anyone else gets the way in alone: nothing of what was said.
  const outside = state();
  meWithRole(outside, []);
  await show(<Eng />, { state: outside });
  expect(words()).not.toContain("Achei a causa");
  expect(words()).not.toContain("Administrators can read it");
  expect(pressable("Join the channel")).not.toBeNull();
});

test("a new page is written for whom its sheet says, the choice in sight from the start", async () => {
  await show(<WikiNewSheet title="Payroll" />);
  expect(field("Title").value).toBe("Payroll");
  expect(field("Folder (optional)").value).toBe("");
  expect(controls()).toEqual(expect.arrayContaining(["Everyone in the workspace", "Only me", "Specific people"]));
  await press("Only me");
  await press("Create and write");
  const params = { title: "Payroll", folder: "", who: "u-walter" };
  expect(phone.opened).toEqual([{ pathname: "/wiki-write", params }]);
  const state = seedState();
  await show(<WikiWriteScreen {...params} />, { state });
  await press("Save");
  const audience = { mode: "people", userIds: ["u-walter"] };
  expect(asked(state, "wiki.create").map((args) => args[1])).toMatchObject([{ title: "Payroll", audience }]);
});
