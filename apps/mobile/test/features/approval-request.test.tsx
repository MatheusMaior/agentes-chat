import { describe, expect, test } from "bun:test";
import type { Approval } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { message, openChat } from "../chat";
import {
  ADA_ID,
  asked,
  controls,
  ENG_ID,
  type FakeState,
  meAsAdmin,
  meWithRole,
  on,
  phone,
  press,
  pressable,
  seedState,
  show,
  type,
  until,
  words,
} from "../render";
import { approval } from "./fixtures";

const { ApprovalSheet } = await import("../../src/features/approvals/ApprovalSheet");
const { ApprovalDetailsScreen } = await import("../../src/features/approvals/RequestScreens");
const { ApprovalInline } = await import("../../src/features/chat/cards");
const { AskProbes, AskStoreProvider } = await import("../../src/features/chat/asks");
const { AskStore } = await import("../../src/features/chat/ask-store");

const now = () => new Date().toISOString();
const ofAda = { agentId: ADA_ID, messageId: "m1" };
const merge = (over: Partial<Approval> = {}) =>
  approval({
    ...ofAda,
    id: "merge",
    connector: "github",
    params: { owner: "acme", repo: "shop", pull_number: 42 },
    why: "The checks passed",
    ...over,
  });
/** A message that goes out: it can't be taken back. */
const send = (over: Partial<Approval> = {}) =>
  approval({
    ...ofAda,
    id: "send",
    tool: "gmail_send_email",
    scope: "gmail:send",
    connector: "gmail",
    params: { to: "rui@example.com", subject: "Quote", body: "Hi Rui" },
    why: "Rui asked for the price",
    ...over,
  });
const withApprovals = (...approvals: Approval[]) => Object.assign(seedState(), { approvals });

const ahead = () => new Date(Date.now() + 86_400_000).toISOString();

const Card = () => <ApprovalInline approvalId="merge" messageId="m1" />;
const Sheet = ({ id }: { id: string }) => <ApprovalSheet id={id} onClose={() => {}} />;

/** These words are on screen, in this order. */
function inOrder(...parts: string[]) {
  const at = parts.map((part) => words().indexOf(part));
  expect(parts.filter((_, i) => at[i] === -1)).toEqual([]);
  expect(at).toEqual(at.toSorted((a, b) => a - b));
}

describe("deciding a request", () => {
  const inChat = <ApprovalInline approvalId="send" messageId="m1" />;
  const refused = send({ id: "other", status: "refused", canDecide: false });
  test.each([
    ["its card in the conversation", inChat, [send()], "Hold to approve", ["send"]],
    ["its sheet", <Sheet key="sheet" id="send" />, [send()], "Hold to approve", ["send"]],
    ["a card of several, the last one left", inChat, [send(), refused], "Hold to approve", ["send"]],
    ["a card of several, all at once", inChat, [send(), merge()], "Approve all", ["send", "merge"]],
  ])("on %s, what can't be taken back is approved by a hold, never by a tap", async (_, ui, requests, name, ids) => {
    const { state } = await show(ui, { state: withApprovals(...requests) });
    const approved = () => state.approvals.filter((a) => a.status === "approved").map((a) => a.id);
    await press(name);
    expect(approved()).toEqual([]);
    await press(name, { hold: 800 });
    expect(approved()).toEqual(ids);
  });

  test("a hold let go early approves nothing", async () => {
    const { state } = await show(<Sheet id="send" />, { state: withApprovals(send()) });
    await press("Hold to approve", { hold: 400 });
    expect(asked(state, "approvals.approve")).toEqual([]);
  });

  test("a request that joins the card during the hold is not approved with it", async () => {
    let readAgain = () => {};
    const Live = () => {
      const client = useQueryClient();
      readAgain = () => void client.invalidateQueries();
      return null;
    };
    const { state } = await show([<Live key="live" />, inChat], { state: withApprovals(send(), merge()) });
    setTimeout(() => {
      state.approvals = [...state.approvals, send({ id: "late" })];
      readAgain();
    }, 200);
    await press("Approve all", { hold: 800 });
    const approved = asked(state, "approvals.decideMany").map((args) => new Set(args[1] as string[]));
    expect(approved).toEqual([new Set(["send", "merge"])]);
  });

  test("a decision that fails after its sheet was closed still says so", async () => {
    let fails = (_: Error) => {};
    const Closes = () => {
      const [open, setOpen] = useState(true);
      return open ? <ApprovalSheet id="merge" onClose={() => setOpen(false)} /> : null;
    };
    await show(<Closes />, {
      state: withApprovals(merge()),
      server: (api) => {
        api.approvals.approve = () => new Promise((_, no) => (fails = no));
      },
    });
    await press("Approve");
    await press("Close");
    fails(new Error("offline"));
    await until(() => expect(words()).toContain("That didn't work"));
  });

  test("what can be undone is approved by a tap", async () => {
    const { state } = await show(<Sheet id="merge" />, { state: withApprovals(merge()) });
    await press("Approve");
    expect(asked(state, "approvals.approve").map((args) => args[1])).toEqual(["merge"]);
  });

  test("a finger that moved the conversation approves nothing with the button it began on", async () => {
    const { state } = await show(<Card />, { state: withApprovals(merge()) });
    await press("Approve", { slides: 40 });
    expect(asked(state, "approvals.approve")).toEqual([]);
  });

  test("Always approve goes with the approval only when it is turned on", async () => {
    const always = async (turnOn: boolean) => {
      const request = merge({ approveAlways: { tool: "github_merge_pull_request", actions: [] } });
      const { state } = await show(<Sheet id="merge" />, { state: withApprovals(request) });
      if (turnOn) await press(/^Always approve/);
      await press("Approve");
      return asked(state, "approvals.approve").map((args) => args[3]);
    };
    expect(await always(true)).toEqual([true]);
    expect(await always(false)).toEqual([undefined]);
  });

  test("refusing asks first, and sends the reason typed there", async () => {
    const { state } = await show(<Card />, { state: withApprovals(merge()) });
    await press("Refuse");
    expect(asked(state, "approvals.refuse")).toEqual([]);
    await type(/Refuse/, "Not today");
    await press("Refuse");
    expect(asked(state, "approvals.refuse").map((args) => args.slice(1))).toEqual([["merge", "Not today"]]);
  });

  test.each([
    ["card", <Card key="card" />],
    ["sheet", <Sheet key="sheet" id="merge" />],
  ])("on its %s, a switch an agent asks for is allowed or left off at once, with no reason asked", async (_, ui) => {
    const github = { tool: "request_permission", scope: "", connector: null, title: "Turn on: GitHub" };
    const { state } = await show(ui, {
      state: withApprovals(merge({ ...github, params: { permission: "connector:conn-gh" } })),
    });
    expect(pressable("Allow")).not.toBeNull();
    await press("Not now");
    expect(asked(state, "approvals.refuse").map((args) => args.slice(1))).toEqual([["merge", undefined]]);
  });

  test("the card says what is asked, where and why before its buttons, and opens the whole request", async () => {
    await show(<Card />, { state: withApprovals(merge()) });
    inOrder("Merge PR #42", "acme/shop", "The checks passed", "Approve");
    await press("See details");
    expect(phone.opened).toEqual(["/approval/merge"]);
  });

  test("the sheet says who asks, why, what it does and that it can't be undone before its buttons", async () => {
    await show(<Sheet id="send" />, { state: withApprovals(send()) });
    inOrder("Ada asks for your approval", "Rui asked for the price", "can't be undone", "Hold to approve");
    await press("See details");
    expect(phone.opened).toEqual(["/approval-details/send"]);
  });

  test.each([
    ["team", "Leaves the company"],
    ["personal", "Goes to someone else"],
  ] as const)(
    "in a %s workspace, the sheet of what leaves it says it %s, and the card does not",
    async (mode, says) => {
      const state = withApprovals(send());
      const org = state.me?.organizations[0];
      if (org) org.mode = mode;
      await show(<Sheet id="send" />, { state });
      expect(words()).toContain(`${says} · can't be undone`);
      await show(inChat, { state });
      expect(words()).toContain("Rui asked for the price");
      expect(words()).not.toContain(says);
    },
  );

  test("the sheet warns of nothing on what can be undone", async () => {
    await show(<Sheet id="merge" />, { state: withApprovals(merge()) });
    expect(words()).not.toContain("can't be undone");
  });

  test("approved now, what runs later says when, and that nothing asks again", async () => {
    await show(<Sheet id="send" />, { state: withApprovals(send({ runAt: ahead() })) });
    inOrder("Approves a future action: it runs by itself", "Hold to approve");
  });

  test("a read an outsider's email asked for says where what it finds can go: card, card of several, sheet", async () => {
    const line = "What this finds can go into the answer to marco@example.net, which is sent without asking again.";
    const origin = { kind: "unattended" as const, answersTo: "marco@example.net" };
    const read = (over: Partial<Approval> = {}) =>
      send({
        tool: "read_wiki_page",
        scope: "wiki:read",
        connector: null,
        params: { slug: "prices" },
        origin,
        ...over,
      });
    for (const [ui, ...requests] of [
      [inChat, read()],
      [inChat, read(), read({ id: "other" })],
      [<Sheet key="sheet" id="send" />, read()],
    ] as const) {
      await show(ui, { state: withApprovals(...requests) });
      expect(words()).toContain(line);
    }
    await show(<Sheet id="send" />, { state: withApprovals(read({ status: "approved", canDecide: false })) });
    expect(words()).not.toContain(line);
  });

  test("who may not decide gets no buttons, and reads who can", async () => {
    const theirs = send({ canDecide: false, ownerUserId: "u-joao" });
    await show(<Sheet id="send" />, { state: withApprovals(theirs) });
    expect(controls()).toEqual(["Close", "See details"]);
    expect(words()).toContain("Only João or an admin can decide.");
    await show(inChat, { state: withApprovals(theirs) });
    expect(controls()).toEqual(["See details"]);
    expect(words()).toContain("Waiting for João");
    const nobodys = withApprovals(theirs);
    Object.assign(nobodys.agents.find((agent) => agent.id === ADA_ID) ?? {}, { ownerUserId: null });
    nobodys.approvals = [{ ...theirs, ownerUserId: null }];
    await show(inChat, { state: nobodys });
    expect(controls()).toEqual(["See details"]);
  });

  // João's own access: only he decides them.
  const joaos: Partial<Approval> = {
    canDecide: false,
    approvers: { label: "João", requestedByUserId: "u-joao", requesterDecides: true, askerOnly: true },
  };
  const inEng = (...approvals: Approval[]) => {
    const state = withApprovals(...approvals.map((a) => ({ ...a, channelId: ENG_ID, threadId: null })));
    state.messages = [message({ id: "m1", author: { type: "agent", id: ADA_ID }, meta: { approvalId: "merge" } })];
    return openChat({ state });
  };
  test.each([
    ["a request", [merge(joaos)], "“Merge PR #42”"],
    ["a card of several", [merge(joaos), send(joaos)], "“Merge PR #42, "],
  ])("%s only its asker decides says so, and the agent can be asked to ask me instead", async (_, requests, title) => {
    const { state } = await inEng(...requests);
    expect(words()).toContain("Waiting for João");
    await press("Ask me instead");
    const posted = asked(state, "chat.post").map((args) => [args[1], (args[2] as { body: string }).body]);
    expect(posted).toEqual([[ENG_ID, expect.stringContaining(`@ada ask me instead to decide ${title}`)]]);
  });

  test("a card of several with one of them mine to decide has its buttons, and doesn't offer to ask me", async () => {
    await inEng(merge(joaos), send());
    expect(pressable("Hold to approve")).not.toBeNull();
    expect(pressable("Ask me instead")).toBeNull();
  });
});

describe("a request that ended", () => {
  test("out of time, it has no buttons left", async () => {
    const late = send({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    await show(<Sheet id="send" />, { state: withApprovals(late) });
    expect(controls()).toEqual(["Close", "See details"]);
    expect(words()).toContain("Expired");
  });

  const approved = { status: "approved", canDecide: false, decidedByUserId: "u-walter", decidedAt: now() } as const;

  // Three days ago reads as a weekday, five as another: never today's clock.
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  const weekday = (date: Date) => new Intl.DateTimeFormat("en", { weekday: "short" }).format(date);
  const byJoao = { canDecide: false, decidedByUserId: "u-joao", decidedAt: daysAgo(3).toISOString() };
  const HOW: [string, Partial<Approval>, string][] = [
    ["approved by someone", { ...byJoao, status: "approved" }, `Approved by João ·\u00a0${weekday(daysAgo(3))}`],
    ["refused by me", { ...byJoao, status: "refused", decidedByUserId: "u-walter" }, "Refused by you"],
    ["refused with a reason", { ...byJoao, status: "refused", reason: "Not on a Friday" }, "Reason: Not on a Friday"],
    // Nobody decided it: its date is the time it ran out.
    [
      "never decided",
      { status: "expired", canDecide: false, decidedAt: null, expiresAt: daysAgo(5).toISOString() },
      `Expired ·\u00a0${weekday(daysAgo(5))}`,
    ],
    ["out of time while the card shows", { expiresAt: new Date(Date.now() - 1000).toISOString() }, "Expired"],
  ];
  test.each(HOW)("%s, its card keeps what was asked and says how and when it ended", async (_, how, says) => {
    await show(<Card />, { state: withApprovals(merge(how)) });
    inOrder("Merge PR #42", "The checks passed", says);
    expect(controls()).toEqual(["See details"]);
  });

  test("on a card of several, each ended one is a line of its own while another waits, then a card of its own", async () => {
    const theirs = merge({ ...byJoao, status: "approved" });
    await show(<Card />, { state: withApprovals(theirs, send()) });
    inOrder("Merge PR #42", "Approved by João", "Hold to approve");
    await show(<Card />, { state: withApprovals(theirs, send({ ...byJoao, status: "refused" })) });
    expect(words()).toContain("Approved by João");
    expect(words()).toContain("Refused by João");
    expect(controls()).toEqual(["See details", "See details"]);
  });

  test.each([
    ["alone", []],
    ["on a card of several", [send()]],
  ])("its time runs out while the card shows, %s: its buttons go", async (_, others) => {
    const soon = merge({ expiresAt: new Date(Date.now() + 1_500).toISOString() });
    await show(<Card />, { state: withApprovals(soon, ...others) });
    expect(words()).not.toContain("Expired");
    await until(() => expect(words()).toContain("Expired"));
    expect(controls().filter((name) => /^(Approve|Approve all|Merge PR.*)$/.test(name))).toEqual([]);
  });

  test("the conversation follows where a waiting card stands, and stops once it ended", async () => {
    const drawn = async (over: Partial<Approval>) => {
      const store = new AskStore();
      await show(
        <AskStoreProvider store={store}>
          <Card />
        </AskStoreProvider>,
        { state: withApprovals(merge(over)) },
      );
      return store.cardOf("merge") !== undefined;
    };
    expect(await drawn({})).toBe(true);
    expect(await drawn({ ...byJoao, status: "approved" })).toBe(false);
  });

  test.each([
    ["just asked", now()],
    ["whose first request is more than a day old", new Date(Date.now() - 30 * 3_600_000).toISOString()],
  ])("a card of several %s waits in the conversation until its last request is decided", async (_, createdAt) => {
    const store = new AskStore(true);
    const card = message({ id: "m1", author: { type: "agent", id: ADA_ID }, meta: { approvalId: "merge" }, createdAt });
    const docked = async (...requests: Approval[]) => {
      await show(
        <AskStoreProvider store={store}>
          <AskProbes messages={[card]} />
          <Card />
        </AskStoreProvider>,
        { state: withApprovals(...requests) },
      );
      return store.getDock().entries.flatMap((e) => e.ids);
    };
    const others = [send(), send({ id: "third" }), send({ id: "theirs", canDecide: false })];
    expect((await docked(merge(), ...others)).sort()).toEqual(["merge", "send", "third"]);
    expect((await docked(merge({ ...byJoao, status: "approved" }), ...others)).sort()).toEqual(["send", "third"]);
    expect(await docked(merge({ ...byJoao, status: "approved" }), send({ ...byJoao, status: "refused" }))).toEqual([]);
  });

  test("on a card of several, one approved that never ran says so, with no buttons of its own", async () => {
    const never = merge({ ...approved, result: { ok: false, text: "", notRunAfter: "send" } });
    await show(<Card />, { state: withApprovals(never, send()) });
    inOrder("Merge PR #42", "Approved by you", "not run: the request before it wasn't approved", "Hold to approve");
    expect(pressable(/Merge PR #42/)).toBeNull();
  });

  test.each([
    ["alone", []],
    ["on a card of several", [send()]],
  ])("approved ahead, %s, it says when it runs, and Cancel asks before it withdraws it", async (_, others) => {
    const later = merge({ ...approved, runAt: ahead(), canCancel: true });
    const { state } = await show(<Card />, { state: withApprovals({ ...later }, ...others) });
    expect(words()).toContain("Scheduled for");
    await press("Cancel");
    expect(asked(state, "approvals.cancel")).toEqual([]);
    await press("Back");
    expect(asked(state, "approvals.cancel")).toEqual([]);
    await press("Cancel");
    await press("Cancel");
    expect(asked(state, "approvals.cancel").map((args) => args[1])).toEqual(["merge"]);
    await show(<Card />, { state: withApprovals({ ...later, canCancel: false }, ...others) });
    expect(words()).toContain("Scheduled for");
    expect(pressable("Cancel")).toBeNull();
  });
});

describe("the request's details", () => {
  const Details = () => <ApprovalDetailsScreen id="merge" />;

  test("the values it runs with, the exact call, where it was asked, who decides and until when", async () => {
    await show(<Details />, { state: withApprovals(merge()) });
    inOrder("What Ada will do", "shop", "github_merge_pull_request(owner, repo, pull_number)", "Asked");
    inOrder("Who can decide", "Only João or an admin can decide.", "Valid until");
  });

  test("when its agent asks: a choice there is for the next requests, and approves nothing", async () => {
    const { state } = await show(<Details />, { state: withApprovals(merge()) });
    await press("Only what is risky");
    await press("Never ask");
    expect(asked(state, "agents.update").map((args) => args.slice(1))).toEqual([[ADA_ID, { approvalsLevel: "never" }]]);
    expect(state.approvals[0]?.status).toBe("pending");
  });

  test("only who administers may set it for every agent, and who can't edit the agent isn't offered it", async () => {
    const opened = async (as: (state: FakeState) => void) => {
      const state = withApprovals(merge());
      as(state);
      await show(<Details />, { state });
      if (!pressable("Only what is risky")) return "not offered";
      await press("Only what is risky");
      return pressable("For every agent in the workspace") ? "every agent" : "this agent";
    };
    expect(await opened(meAsAdmin)).toBe("every agent");
    expect(await opened((state) => meWithRole(state, ["manage_agents"]))).toBe("this agent");
    expect(await opened((state) => meWithRole(state, ["approve_actions"]))).toBe("not offered");
  });

  test("for every agent, it reaches the workspace, Undo takes it back from all, and the switch starts off again", async () => {
    const { state } = await show(<Details />, { state: withApprovals(merge()) });
    await press("Only what is risky");
    await press("For every agent in the workspace");
    await press("Never ask");
    await press("Undo");
    expect(asked(state, "orgs.setApprovalsLevel").map((args) => args[1])).toEqual([
      { level: "never", everyAgent: true },
      { level: "risky" },
    ]);
    await press("Only what is risky");
    expect(on().getByRole("switch", { name: "For every agent in the workspace", checked: false })).toBeTruthy();
    await press("Always ask");
    expect(asked(state, "agents.update").map((args) => args.slice(1))).toEqual([
      [ADA_ID, { approvalsLevel: "always" }],
    ]);
  });
});
