import { type ApiClient, type CodingProvider, type CodingTask, codingAppLabel } from "@agenteschat/client";
import { en } from "@agenteschat/i18n/en";
import { ADA_ID, type FakeState, fakeBrowserOf, fakeMachinesOf, NOW, ORG_ID, seedDm } from "../../test/fake-api";
import { said } from "./said";

/** One an agent started: only a mentioned session can be of any other app. */
type Started = CodingTask & { provider: CodingProvider };

/** A real thread root and its successive turns, with the same ids in the message and the sidebar. */
export function codingConversation(over: Partial<Started> = {}, parallel = false) {
  const question = "Should I include guest carts too?";
  const task: Started = {
    id: "cart",
    threadId: "coding",
    provider: "t3",
    project: "acme/shop",
    targetLabel: "Engineering",
    branch: "fix/cart-coupon",
    title: "Recalculate the cart after removing a coupon",
    state: "waiting",
    text: question,
    url: "t3-thread://v2/env/mcp:launch:ab2",
    prUrl: null,
    prState: null,
    ci: null,
    canControl: true,
    updatedAt: NOW.toISOString(),
    ...over,
  };
  const receipts: Started = {
    ...task,
    id: "receipts",
    threadId: "receipts-root",
    title: "Export receipts as PDF",
    provider: "orca",
    targetLabel: "devbox",
    branch: null,
    state: "working",
    waitingFor: null,
    text: "I am testing the PDF layout on mobile.",
    url: null,
    prUrl: null,
    prState: null,
    ci: null,
    changes: null,
  };
  const tasks = parallel ? [task, receipts] : [task];
  let state: FakeState;
  return {
    state: (s: FakeState) => {
      state = s;
      const ada = { type: "agent", id: ADA_ID } as const;
      const person = { type: "person", id: s.me?.user.id ?? "" } as const;
      const dm = seedDm(s, ada, { ago: 15, body: "Which change should I work on?" });
      s.approvals = s.approvals.filter((a) => a.agentId !== ADA_ID);
      s.messages.push(
        said(
          "request",
          person,
          `Use ${codingAppLabel(task.provider)} to fix the cart total and test the change.`,
          12,
          {},
          dm,
        ),
        said(
          "coding",
          ada,
          "I will check the total after removing a coupon.",
          11,
          { meta: { codingTask: { id: task.id, requestId: "request", acknowledged: true } } },
          dm,
        ),
      );
      const local = { threadId: "coding" };
      const decision = task.state === "waiting" && !task.text;
      const rejected = task.state === "failed" && !task.url && !task.text;
      const update = {
        ...local,
        meta: {
          readOutside: true,
          codingUpdate: { id: task.id, provider: task.provider, ...(decision || rejected ? { statusOnly: true } : {}) },
        },
      };
      if (rejected)
        s.messages.push(
          said(
            "coding-refused",
            ada,
            en.coding.launch.worktree.replace("{{app}}", codingAppLabel(task.provider)),
            10,
            update,
            dm,
          ),
        );
      if (task.branch || task.state === "waiting")
        s.messages.push(
          said(
            "coding-question",
            ada,
            decision ? `Open ${codingAppLabel(task.provider)} to review the request.` : question,
            10,
            update,
            dm,
          ),
        );
      if (parallel) {
        s.messages.push(
          said("receipt-request", person, "In parallel, use Orca to add a PDF export for receipts.", 9, {}, dm),
          said(
            "receipts-root",
            ada,
            "I will add PDF export and check the layout on mobile.",
            8,
            { meta: { codingTask: { id: receipts.id, requestId: "receipt-request", acknowledged: true } } },
            dm,
          ),
        );
        s.messages.push(
          said("sales", person, "How did sales go this week?", 4, {}, dm),
          said("sales-answer", ada, "Revenue grew by 12%. Friday had the most orders.", 3, { threadId: "sales" }, dm),
        );
      }
      if (task.state !== "waiting") {
        if (task.branch)
          s.messages.push(
            said("coding-why", person, "Why test without signing in?", 9, local, dm),
            said(
              "coding-explanation",
              ada,
              "Guests keep a separate cart. The same coupon can leave a different total there.",
              8,
              local,
              dm,
            ),
            said("coding-reply", person, "Yes, cover both cases and open a PR.", 6, local, dm),
          );
        if (task.text)
          s.messages.push(said("coding-update", ada, task.text, 5, task.state === "working" ? local : update, dm));
      }
      return s;
    },
    prepare: async (api: ApiClient) => {
      if (parallel) {
        await state.openThread?.(ORG_ID, "sales", NOW.toISOString());
        await api.threads.update(ORG_ID, "sales", { title: "Weekly sales" });
        const machine = fakeMachinesOf.get(api)?.pair({ name: "devbox", os: "linux" });
        if (machine) await api.sandbox.setTarget(ORG_ID, ADA_ID, machine.id);
        fakeBrowserOf
          .get(api)
          ?.desktops.set(ADA_ID, { available: true, reason: null, running: false, canControl: true });
      }
      for (const entry of tasks) {
        if (!entry.threadId) continue;
        await state.openThread?.(ORG_ID, entry.threadId, NOW.toISOString());
        await api.threads.update(ORG_ID, entry.threadId, { title: entry.title });
      }
      api.code.conversationTasks = async () =>
        tasks.map(({ id, threadId, title, state, provider, project, ci, prState, updatedAt, waitingFor, text }) => ({
          id,
          agentId: ADA_ID,
          threadId: threadId ?? null,
          threadState: "open",
          waitingFor: state === "waiting" ? (waitingFor ?? (text ? "answer" : "app")) : null,
          ci,
          prState,
          updatedAt,
          title,
          state,
          provider,
          project,
        }));
      api.code.task = async (_, id) => tasks.find((t) => t.id === id) ?? task;
    },
  };
}
