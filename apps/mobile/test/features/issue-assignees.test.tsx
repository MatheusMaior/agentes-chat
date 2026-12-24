import { expect, test } from "bun:test";
import { ADA_ID, press, Stacked, show, swipeBack, type } from "../render";

const { NewIssueForm } = await import("../../src/features/issues/NewIssueForm");
const { TaskPickScreen } = await import("../../src/features/issues/TaskPickScreen");

test("a new task given to a person and an agent is the person's too, and the agent starts on it", async () => {
  const made: unknown[] = [];
  const started: unknown[] = [];
  await show(<Stacked first={<NewIssueForm />} screens={{ "/issues/pick": TaskPickScreen }} />, {
    server: (api) => {
      const { create, askAgent } = api.issues;
      api.issues.askAgent = async (...args) => {
        started.push(args.at(-1));
        return askAgent(...args);
      };
      api.issues.create = async (...args) => {
        made.push(args.at(-1));
        return create(...args);
      };
    },
  });
  await type("Title", "Ship it");
  await press("Nobody");
  await press("You");
  await press(/^Ada/);
  await swipeBack();
  await press("Create");
  expect(made).toMatchObject([{ assignees: [{ type: "person", id: "u-walter" }] }]);
  expect(started).toEqual([ADA_ID]);
});
