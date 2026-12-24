import type { ApiClient, Issue } from "@agenteschat/client";
import { ADA_ID, type FakeState, LODI_ID, NOW, ORG_ID, seedDm, withRightHand } from "../../test/fake-api";
import { lineOf } from "./open-page";

/** Made-up task titles for a reply's buttons to the pages it sent on the outside chat. */
export const VIEW_TASK_TITLE = {
  long: "Move the billing emails to the new template and check every language before Friday's release",
  // Past what a button shows on a phone, with a path no space breaks.
  worst:
    "Rewrite the onboarding emails for every language, check each one in Gmail, Outlook and Apple Mail before the release on Friday, then file what breaks in apps/web/src/components/onboarding/WelcomeEmailPreviewFrame.tsx",
} as const;

const TASK_ID = "00000000-0000-4000-8000-0000000000e1";
const TASK_NUMBER = 412;

/**
 * Lodi's DM: Walter's ask, then Lodi's reply that sent him the board, a task and Ada's screen on the outside chat
 * (`meta.views`), which the app shows as buttons under it.
 */
export function lodiViews(state: FakeState) {
  withRightHand(state);
  const channelId = seedDm(state, { type: "agent", id: LODI_ID }, { ago: 12, body: "Hi Walter. What do you need?" });
  state.messages.push(
    lineOf(
      "m-ask",
      channelId,
      { type: "person", id: "u-walter" },
      "Send me the board, the billing task and Ada's screen.",
      3,
    ),
    lineOf(
      "m-views",
      channelId,
      { type: "agent", id: LODI_ID },
      "Sent them to you on Telegram. Here they are too.",
      2,
      {
        meta: {
          views: [
            { kind: "board", id: ORG_ID },
            { kind: "task", id: TASK_ID, number: TASK_NUMBER },
            { kind: "screen", id: ADA_ID },
          ],
        },
      },
    ),
  );
  return state;
}

/** The task Lodi's reply sent, titled `title`: the fake server answers it by its number, with the id the reply names. */
export function viewTask(api: ApiClient, title: string) {
  const issues = api.issues;
  const get = issues.get.bind(issues);
  const at = new Date(NOW.getTime() - 90 * 60_000).toISOString();
  const task: Issue = {
    id: TASK_ID,
    number: TASK_NUMBER,
    title,
    description: "",
    status: "todo",
    columnId: "col-todo",
    boardRank: 0,
    priority: "normal",
    assignees: [{ type: "agent", id: ADA_ID }],
    labels: [],
    dueDate: null,
    criteria: [],
    createdBy: { type: "person", id: "u-walter" },
    source: { type: "manual" },
    channelId: null,
    pullRequests: [],
    githubUrl: null,
    artifacts: [],
    createdAt: at,
    updatedAt: at,
  };
  issues.get = async (orgId, number) => (number === TASK_NUMBER ? structuredClone(task) : get(orgId, number));
}
