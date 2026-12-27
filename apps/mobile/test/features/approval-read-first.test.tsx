import { describe, expect, test } from "bun:test";
import type { Approval } from "@agenteschat/client";
import { fakeMachinesOf, withChatPrefs } from "../../../web/test/fake-api";
import { emailToReadFirst, pagesToReadFirst } from "../../../web/test/fakes/read-first-sample";
import { message, openChat } from "../chat";
import {
  ADA_ID,
  asked,
  controls,
  ENG_ID,
  type FakeState,
  phone,
  press,
  pressable,
  seedState,
  show,
  type,
  words,
} from "../render";
import { approval, managedTask } from "./fixtures";

const { ApprovalSheet } = await import("../../src/features/approvals/ApprovalSheet");
const { ApprovalInline } = await import("../../src/features/chat/cards");
const { TaskScreen } = await import("../../src/features/task-manager/TaskScreen");

const FIXED = "This may use something from inside";
const Sheet = ({ of: a }: { of: Approval }) => <ApprovalSheet id={a.id} onClose={() => {}} />;
const Card = ({ of: a }: { of: Approval }) => <ApprovalInline approvalId={a.id} messageId={a.messageId ?? ""} />;

/** The seed with only this request in it, and these on its card. */
function only(make: (state: FakeState) => Approval, ...others: (Partial<Approval> & { id: string })[]) {
  const state = seedState();
  const first = make(state);
  const { agentId, channelId, messageId } = first;
  state.approvals = [first, ...others.map((over) => approval({ agentId, channelId, messageId, ...over }))];
  return { state, first };
}
const approved = (state: FakeState) => state.approvals.filter((a) => a.status === "approved").map((a) => a.id);
const opens = (a: Approval) => expect(phone.opened).toEqual([`/approval/${a.id}`]);

describe("a request to read first", () => {
  test("its card approves nothing: it opens the sheet to read it", async () => {
    const { state, first } = only(emailToReadFirst);
    await show(<Card of={first} />, { state });
    expect(controls().filter((name) => /approve/i.test(name))).toEqual([]);
    await press("Read it");
    opens(first);
    expect(state.calls.filter((c) => c.method.startsWith("approvals.approve"))).toEqual([]);
  });

  test("over the field it waits on me, and only opens to be read", async () => {
    const { state, first } = only(emailToReadFirst);
    withChatPrefs(state, { dockRequests: true });
    state.messages = [
      message({ id: first.messageId ?? "", author: { type: "agent", id: ADA_ID }, meta: { approvalId: first.id } }),
    ];
    first.channelId = ENG_ID;
    await openChat({ state });
    expect(pressable("Fold the request")).not.toBeNull();
    await press("Read it");
    opens(first);
    expect(approved(state)).toEqual([]);
  });

  test("on its task's page it only opens to be read", async () => {
    const { state, first } = only(emailToReadFirst);
    first.runId = "r1";
    state.taskManager = {
      tasks: [managedTask({ agentId: ADA_ID, channelId: ENG_ID, status: "waiting_approval" })],
      ended: [],
      activity: {},
    };
    state.taskSteps = { r1: { run: { createdAt: first.createdAt, finishedAt: null }, steps: [] } };
    await show(<TaskScreen runId="r1" />, {
      state,
      server: (api) => void fakeMachinesOf.get(api)?.pair({ id: "m1", name: "Studio" }),
    });
    await press("Read it");
    opens(first);
    expect(approved(state)).toEqual([]);
  });

  test("Approve all leaves it out, and it stays to be read by itself", async () => {
    const { state, first } = only(emailToReadFirst, { id: "x" }, { id: "y" });
    await show(<Card of={first} />, { state });
    await press("Approve all");
    expect(approved(state).toSorted()).toEqual(["x", "y"]);
    await press("Read it");
    opens(first);
  });

  test("the line on whom the rest waits counts only those somebody else decides", async () => {
    const { state, first } = only(emailToReadFirst, { id: "x" }, { id: "y" }, { id: "z", canDecide: false });
    await show(<Card of={first} />, { state });
    expect(words()).toContain("You can decide 2 of 3:");
  });

  test("beside one other request the card has no Approve for either, only the way to read it", async () => {
    const { state, first } = only(emailToReadFirst, { id: "x" });
    await show(<Card of={first} />, { state });
    expect(controls().filter((name) => /approve|refuse/i.test(name))).toEqual([]);
    await press("Read it");
    opens(first);
  });

  test("the sheet shows the whole email, everyone who gets it and what it answers over Approve, which says it was read", async () => {
    const { state, first } = only((s) => emailToReadFirst(s, { long: true }));
    await show(<Sheet of={first} />, { state });
    const shown = words();
    const { to = [], cc = [], bcc = [] } = first.email ?? {};
    for (const address of [...to, ...cc, ...bcc]) expect(shown).toContain(address);
    for (const line of (first.email?.body ?? "").split("\n")) expect(shown).toContain(line);
    expect(shown).toContain("holdings.example.com> wrote");
    const at = [FIXED, "Bcc", "The last line of the email.", "See details"].map((part) => shown.indexOf(part));
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
    expect(controls().some((name) => /whole email/i.test(name))).toBe(false);
    // The decision ends the sheet, under all of it.
    expect(controls().slice(-3)).toEqual(["See details", "Approve", "Refuse"]);
    await press("Approve");
    expect(approved(state)).toEqual([first.id]);
  });

  test("the sheet of pages to open shows every address whole, as plain text", async () => {
    const { state, first } = only(pagesToReadFirst);
    await show(<Sheet of={first} />, { state });
    expect(words()).toContain(FIXED);
    for (const url of (first.params as { urls: string[] }).urls) expect(words()).toContain(url);
    await press("Approve");
    expect(approved(state)).toEqual([first.id]);
  });

  test("who can't decide it sees no line to read it and no buttons", async () => {
    const { state, first } = only((s) => Object.assign(emailToReadFirst(s), { canDecide: false }));
    await show(<Sheet of={first} />, { state });
    expect(words()).not.toContain(FIXED);
    expect(controls().filter((name) => /approve|refuse|read it/i.test(name))).toEqual([]);
  });

  test("refusing says what the note does: a new version of an email, nothing about learning elsewhere", async () => {
    const mail = only(emailToReadFirst);
    await show(<Card of={mail.first} />, { state: mail.state });
    await press("Refuse");
    expect(words()).toContain("Ada writes it again and asks you. With no note, nothing is sent.");
    await type(/Refuse/, "Say 5 days");
    await press("Refuse");
    expect(asked(mail.state, "approvals.refuse").map((args) => args.slice(1))).toEqual([[mail.first.id, "Say 5 days"]]);
    const pages = only(pagesToReadFirst);
    await show(<Card of={pages.first} />, { state: pages.state });
    await press("Refuse");
    expect(words()).not.toMatch(/learns|writes it again/);
  });
});
