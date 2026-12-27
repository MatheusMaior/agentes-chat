import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Approval } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ApprovalDetailsDialog } from "@/pages/ApprovalsPage";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  LODI_ID,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
  withRightHand,
} from "./fake-api";
import { notification } from "./fakes/notifications";
import { emailToReadFirst, pagesToReadFirst } from "./fakes/read-first-sample";
import { renderApp, renderPage, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/*
 * A request that may let out something from inside the workspace (`Approval.readFirst`): each place that shows it either
 * shows all of it beside Approve, or has no Approve and opens it.
 */

const LINE = "Isto pode usar algo de dentro de Acme. Leia antes de aprovar.";
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const approveIn = (el: Element) => within(el as HTMLElement).queryByRole("button", { name: "Aprovar" });
const readIt = (el: Element) => within(el as HTMLElement).queryByRole("link", { name: "Ler" });
const cardOf = () => screen().getByRole("group", { name: "Pedido de aprovação" });
const dialog = () => screen().getByRole("dialog");
/** What `el` holds of the request comes before its decision, which nothing keeps in view over it. */
function decidedAfterAll(el: Element) {
  const bar = approveIn(el) as HTMLElement;
  expect(bar.closest(".ac-details__foot, .rqp__dock:not(.rqp__dock--end)") === null).toBe(true);
  const last = el.querySelector(".email-letter__body, .ap-exact") as HTMLElement;
  expect(last.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}
const statusOf = (state: FakeState, id = "ap-merge") => state.approvals.find((a) => a.id === id)?.status;
const open = async (state: FakeState, path = `/c/${ENG_ID}`) => {
  await renderApp(`/org/${ORG_ID}${path}`, { api: createFakeApi(state) });
  await settle(6);
};
const beside = (state: FakeState, over: Partial<Approval>) => {
  const [first] = state.approvals;
  if (!first) throw new Error("no approval");
  const a = {
    ...structuredClone(first),
    readFirst: false,
    email: null,
    trigger: null,
    tool: "crm_create_quote",
    params: {},
    ...over,
  };
  state.approvals.push(a as Approval);
  return a;
};
const inbox = (state: FakeState) => {
  state.proposals = [];
  state.notifications = [
    notification({
      id: "n-1",
      kind: "approval",
      waiting: true,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { approvalId: "ap-merge", channelId: ENG_ID },
    }),
  ];
  return state;
};

/** The whole of the long email is in `el`: everybody it goes to, its last line, what was asked and by whom, the line. */
function showsWholeEmail(el: Element, a: Approval) {
  const text = el.textContent ?? "";
  for (const address of [...(a.email?.to ?? []), ...(a.email?.cc ?? []), ...(a.email?.bcc ?? [])])
    expect(text).toContain(address);
  expect(el.querySelector(".email-letter__body")?.textContent).toBe(a.email?.body ?? "");
  expect(el.querySelector(".email-letter__body")?.hasAttribute("data-folded")).toBe(false);
  expect(text).toContain(`${a.trigger?.from} escreveu`);
  expect(el.querySelector(".rq-trigger__text")?.textContent).toBe(a.trigger?.text ?? "");
  // The email's room is one no person opens.
  expect(within(el as HTMLElement).queryByText("Abrir na conversa")).toBeNull();
  expect(text.split(LINE)).toHaveLength(2);
}
function showsWholePages(el: Element, a: Approval) {
  for (const url of a.params.urls as string[]) expect(el.textContent).toContain(url);
  // Words, never links: a click on one could carry them out.
  expect(el.querySelector('a[href*="carrier.example.com"]')).toBeNull();
  expect(el.textContent?.split(LINE)).toHaveLength(2);
}

describe("the card in its conversation", () => {
  test("opens whole, and its Approve says it was read", async () => {
    const state = seedState();
    const a = emailToReadFirst(state, { long: true });
    await open(state);
    showsWholeEmail(cardOf(), a);
    await click(approveIn(cardOf()) as Element);
    expect(statusOf(state)).toBe("approved");
  });

  test("folded, it has no Approve: Read it opens all of it in the details, where it is approved", async () => {
    const state = seedState();
    const a = emailToReadFirst(state, { long: true });
    await open(state);
    await click(within(cardOf()).getByRole("button", { name: "Ocultar detalhes" }));
    expect(cardOf().textContent).not.toContain("The last line of the email.");
    expect(approveIn(cardOf())).toBeNull();
    await click(readIt(cardOf()) as Element);
    expect(statusOf(state)).toBe("pending");
    showsWholeEmail(dialog(), a);
    decidedAfterAll(dialog());
    await click(approveIn(dialog()) as Element);
    expect(statusOf(state)).toBe("approved");
  });

  test("web pages: every address whole, as plain words", async () => {
    const state = seedState();
    const a = pagesToReadFirst(state);
    await open(state);
    showsWholePages(cardOf(), a);
    await click(within(cardOf()).getByRole("button", { name: "Ocultar detalhes" }));
    await click(readIt(cardOf()) as Element);
    // Not under the details' fold.
    expect(dialog().querySelector(".ap-review__more .ap-exact")).toBeNull();
    showsWholePages(dialog(), a);
    decidedAfterAll(dialog());
  });

  test("a long question folds, and See more shows it whole, where the answer never folds", async () => {
    const state = seedState();
    const a = emailToReadFirst(state, { long: true });
    // No layout here: the question's words measure past where they fold.
    const { ResizeObserver: noLayout } = globalThis;
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    globalThis.ResizeObserver = class extends noLayout {
      constructor(private readonly report: ResizeObserverCallback) {
        super(report);
      }
      override observe(target: Element) {
        if (target.classList.contains("rq-trigger__text"))
          queueMicrotask(() => this.report([{ target } as ResizeObserverEntry], this));
      }
    };
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("rq-trigger__text") ? 900 : 0;
      },
    });
    try {
      await open(state);
      const question = cardOf().querySelector(".rq-trigger__text") as HTMLElement;
      expect(question.classList.contains("is-folded")).toBe(true);
      expect(cardOf().querySelector(".email-letter__body")?.textContent).toBe(a.email?.body ?? "");
      await click(within(cardOf()).getByRole("button", { name: "Ver mais" }));
      expect(question.classList.contains("is-folded")).toBe(false);
      expect(within(cardOf()).queryByRole("button", { name: "Ver mais" })).toBeNull();
    } finally {
      globalThis.ResizeObserver = noLayout;
      if (height) Object.defineProperty(HTMLElement.prototype, "scrollHeight", height);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    }
  });

  test("whoever can't decide it is told nothing to read, and has no button", async () => {
    const state = seedState();
    emailToReadFirst(state).canDecide = false;
    await open(state);
    expect(cardOf().textContent).not.toContain(LINE);
    expect(approveIn(cardOf())).toBeNull();
    expect(readIt(cardOf())).toBeNull();
  });

  test("any other request is as it was: folded, approved from its face", async () => {
    const state = seedState();
    emailToReadFirst(state).readFirst = false;
    await open(state);
    expect(cardOf().querySelector(".rq__details")).toBeNull();
    await click(approveIn(cardOf()) as Element);
    expect(statusOf(state)).toBe("approved");
  });
});

test("docked over another conversation's composer: only Read it", async () => {
  const state = withChatPrefs(seedState(), { dockRequests: true });
  emailToReadFirst(state);
  // Its message is not among the loaded ones.
  state.messages = state.messages.filter((m) => m.id !== "msg-card");
  await open(state);
  const docked = document.querySelector(".wait-review") as HTMLElement;
  expect(docked).not.toBeNull();
  expect(approveIn(docked)).toBeNull();
  expect(within(docked).queryByRole("button", { name: /detalhes/ })).toBeNull();
  await click(readIt(docked) as Element);
  expect(dialog().textContent).toContain(LINE);
});

test("docked over its own conversation's composer, a few lines high: only Read it, its details open or not", async () => {
  const state = withChatPrefs(seedState(), { dockRequests: true });
  const a = emailToReadFirst(state, { long: true });
  await open(state);
  expect(cardOf().closest(".rq-dock")).not.toBeNull();
  expect(cardOf().querySelector(".rq__details")).toBeNull();
  await click(within(cardOf()).getByRole("button", { name: "Ver detalhes" }));
  expect(approveIn(cardOf())).toBeNull();
  await click(readIt(cardOf()) as Element);
  showsWholeEmail(dialog(), a);
});

test("past what the list of requests reaches, Read it still opens it, from the dock and from a folded card", async () => {
  for (const dockRequests of [true, false]) {
    const state = withChatPrefs(seedState(), { dockRequests });
    const a = emailToReadFirst(state, { long: true });
    beside(state, { id: "ap-newer", messageId: null, createdAt: new Date().toISOString() });
    state.approvalsWindow = 1;
    await open(state);
    if (!dockRequests) await click(within(cardOf()).getByRole("button", { name: "Ocultar detalhes" }));
    await click(readIt(cardOf()) as Element);
    showsWholeEmail(dialog(), a);
    await click(approveIn(dialog()) as Element);
    expect(statusOf(state)).toBe("approved");
    cleanup();
  }
});

test("any other request keeps its decision at the foot of its details and of the inbox", async () => {
  const state = inbox(seedState());
  emailToReadFirst(state).readFirst = false;
  await open(state, "/notifications?approval=ap-merge");
  expect(approveIn(document.body)?.closest(".rqp__dock")?.className).toBe("rqp__dock");
  cleanup();
  await renderPage(<ApprovalDetailsDialog approvalId="ap-merge" onClose={() => {}} />, {
    api: createFakeApi(state),
    org: true,
  });
  await settle(6);
  expect(Boolean(approveIn(dialog())?.closest(".ac-details__foot"))).toBe(true);
});

describe("several on one card", () => {
  test("each to read first is open with its own decision, and the foot has none beside it", async () => {
    const state = seedState();
    const a = emailToReadFirst(state, { long: true });
    beside(state, { id: "ap-two" });
    await open(state);
    const [first, second] = [...cardOf().querySelectorAll<HTMLElement>(".rq__item")];
    if (!first || !second) throw new Error("no items");
    showsWholeEmail(first, a);
    expect(second.querySelector(".rq__details")).toBeNull();
    // The other one's Approve under the open email would read as the email's.
    expect(cardOf().querySelector(".rq__foot")).toBeNull();
    await click(approveIn(first) as Element);
    expect([statusOf(state), statusOf(state, "ap-two")]).toEqual(["approved", "pending"]);
  });

  test("Approve all leaves it waiting", async () => {
    const state = seedState();
    emailToReadFirst(state);
    beside(state, { id: "ap-two" });
    beside(state, { id: "ap-three" });
    await open(state);
    await click(within(cardOf()).getByRole("button", { name: "Aprovar tudo" }));
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args[1]).toEqual(["ap-three", "ap-two"]);
    expect(statusOf(state)).toBe("pending");
  });

  test("the line on whom the rest waits counts only those somebody else decides", async () => {
    const state = seedState();
    emailToReadFirst(state);
    beside(state, { id: "ap-two" });
    beside(state, { id: "ap-three" });
    beside(state, { id: "ap-theirs", canDecide: false });
    await open(state);
    expect(cardOf().textContent).toContain("Você pode decidir 2 de 3:");
  });
});

describe("in the inbox", () => {
  test("an email is whole over its Approve", async () => {
    const state = inbox(seedState());
    const a = emailToReadFirst(state, { long: true });
    await open(state, "/notifications?approval=ap-merge");
    const read = document.querySelector(".ib-read .rqp") as HTMLElement;
    showsWholeEmail(read, a);
    decidedAfterAll(read);
    await click(approveIn(read) as Element);
    expect(statusOf(state)).toBe("approved");
  });

  test("web pages: open from the start, and folded there is only Read it", async () => {
    const state = inbox(seedState());
    const a = pagesToReadFirst(state);
    await open(state, "/notifications?approval=ap-merge");
    const read = document.querySelector(".ib-read .rqp") as HTMLElement;
    showsWholePages(read, a);
    expect(approveIn(read)).not.toBeNull();
    await click(within(read).getByRole("button", { name: "Ocultar detalhes" }));
    expect(approveIn(read)).toBeNull();
    expect(readIt(read)).not.toBeNull();
  });
});

test("the line of a request waiting for it: only Read it", async () => {
  const state = inbox(seedState());
  const a = emailToReadFirst(state);
  Object.assign(a, { runId: "run-first", createdAt: new Date(Date.now() - 10 * 60_000).toISOString() });
  beside(state, {
    id: "ap-later",
    runId: "run-later",
    messageId: "msg-later",
    status: "approved",
    canDecide: false,
    decidedAt: new Date(Date.now() - 60_000).toISOString(),
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    afterIds: ["ap-merge"],
  });
  await open(state, "/notifications?approval=ap-later");
  const held = document.querySelector(".ap-held") as HTMLElement;
  expect(approveIn(held)).toBeNull();
  expect(readIt(held)).not.toBeNull();
});

test("the right hand's summary never puts it among those one tap approves", async () => {
  const state = seedState();
  emailToReadFirst(state).routine = true;
  beside(state, { id: "ap-two", routine: true, messageId: null });
  beside(state, { id: "ap-three", routine: true, messageId: null });
  withRightHand(state);
  seedDm(state, { type: "agent", id: LODI_ID });
  state.messages.push({
    id: "m-digest",
    channelId: `dm-${LODI_ID}`,
    threadId: null,
    author: { type: "agent", id: LODI_ID },
    body: "",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: {
      bodyCode: "action_approvals",
      actionCard: {
        kind: "approvals",
        forUserId: "u-walter",
        params: { approvalIds: ["ap-merge", "ap-two", "ap-three"], why: "", digest: true },
      },
    },
    createdAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await open(state, `/dm/agent/${LODI_ID}`);
  const own = document.querySelector('.rh-cards [data-ask-id="ap-merge"]') as HTMLElement;
  expect(own.textContent).toContain(LINE);
  await click(screen().getByRole("button", { name: /^Aprovar (as|os) 2/ }));
  expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args[1]).toEqual(["ap-two", "ap-three"]);
});

describe("refusing one", () => {
  const HELP = "Ada escreve de novo e pergunta a você. Sem explicação, nada é enviado.";
  const refuse = async (state: FakeState) => {
    await open(state);
    await click(within(cardOf()).getByRole("button", { name: "Recusar" }));
    return cardOf().querySelector(".ap-refuse") as HTMLElement;
  };

  test("an email says what the note does, with no ready reasons and no lesson", async () => {
    const state = seedState();
    emailToReadFirst(state);
    const box = await refuse(state);
    expect(box.querySelector(".ap-refuse__learn")?.textContent).toBe(HELP);
    expect(box.querySelector(".ap-refuse__suggest")).toBeNull();
    // Reading it is for a yes: a no takes nothing.
    await act(async () =>
      fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Sem o desconto, por favor." } }),
    );
    await click(within(box).getByRole("button", { name: /Recusar e avisar/ }));
    expect(statusOf(state)).toBe("refused");
  });

  test("anything else of such work says nothing there", async () => {
    const state = seedState();
    pagesToReadFirst(state);
    const box = await refuse(state);
    expect(box.querySelector(".ap-refuse__learn")).toBeNull();
    expect(box.querySelector(".ap-refuse__suggest")).toBeNull();
  });
});

test("refused, its details give the note as the reason, not as something the agent keeps", async () => {
  const state = inbox(seedState());
  const a = emailToReadFirst(state);
  Object.assign(a, { status: "refused", canDecide: false, reason: "Sem o desconto.", decidedByUserId: "u-walter" });
  a.decidedAt = new Date().toISOString();
  await renderPage(<ApprovalDetailsDialog approvalId="ap-merge" onClose={() => {}} />, {
    api: createFakeApi(state),
    org: true,
  });
  await settle(6);
  expect(dialog().querySelector(".ap-ended__lesson")?.textContent).toBe("Motivo: Sem o desconto.");
  expect(dialog().textContent).not.toContain(LINE);
});
