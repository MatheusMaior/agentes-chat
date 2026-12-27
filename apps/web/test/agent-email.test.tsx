import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, keys } from "@agenteschat/client";
import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { fileSaver } from "../src/components/artifacts/fileSaver";
import { englishAnswers, inEnglish } from "../stories/english";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  fakeAgentEmailOf,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { EMAIL_HEALTH, type FakeAgentEmail } from "./fakes/agent-email";
import { sampleAgentEmail } from "./fakes/agent-email-sample";
import { emailDomainRefusals } from "./fakes/email-domain";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

type Mail = {
  on?: boolean;
  own?: boolean;
  change?: (fake: FakeAgentEmail, state: FakeState) => void;
  readsIt?: boolean;
};
async function open(path: string, { on = true, own = false, change, readsIt = true }: Mail = {}) {
  const state = inEnglish(withRightHand(seedState()) ?? seedState());
  if (state.me) state.me.user = { ...state.me.user, locale: "en", localeAuto: false };
  if (!readsIt) for (const agent of state.agents) agent.canEdit = false;
  const api = createFakeApi(state);
  const fake = fakeAgentEmailOf.get(api);
  if (!fake) throw new Error("no fake");
  if (on) fake.on(undefined, own);
  sampleAgentEmail(fake, ADA_ID);
  change?.(fake, state);
  englishAnswers(api);
  const app = await renderApp(`/org/${ORG_ID}${path}`, { api });
  await settle(6);
  await showIn(app.services, "en");
  await settle(6);
  return { ...app, api, state, fake };
}
const click = async (el: Element | undefined) => {
  if (!el) throw new Error("nothing to click");
  await act(async () => fireEvent.click(el));
  await settle(6);
};
/** One entry of the conversation's own menu, or of a row's. */
const choose = async (entry: string, row?: Element | null) => {
  if (row) await act(async () => fireEvent.contextMenu(row));
  else await act(async () => fireEvent.pointerDown(button("More options") as Element, { button: 0, ctrlKey: false }));
  await settle(6);
  await click(screen().getByRole("menuitem", { name: entry }));
};
const button = (name: string | RegExp) => screen().getAllByRole("button", { name })[0];
const type = async (el: Element, value: string) => {
  await act(async () => fireEvent.change(el, { target: { value } }));
  await settle(6);
};
const shown = () => document.body.textContent ?? "";
const TAB = `/agents/${ADA_ID}?tab=email`;

test("a server where agents have no email shows no trace of it, and a member no agent's email", async () => {
  await open(TAB, { on: false });
  expect(screen().queryByRole("tab", { name: "Email" })).toBeNull();
  expect(shown()).not.toContain("agents.example.com");
  cleanup();
  await open("/settings/email", { on: false });
  expect(screen().queryByRole("switch", { name: "New agents get an address" })).toBeNull();
  cleanup();
  await open(TAB, { readsIt: false });
  expect(screen().queryByRole("tab", { name: "Email" })).toBeNull();
  expect(shown()).not.toContain("Quote for 40 desk chairs");
});

const folder = (name: string) => click(screen().getByRole("radio", { name: new RegExp(`^${name}`) }));
const names = () => [...document.querySelectorAll(".agp-mail__name")].map((e) => e.textContent);

test("the inbox says who, what about and when, and keeps the rest for the conversation", async () => {
  await open(TAB);
  expect(names()).toContain("Priya Nair");
  // Held back, or the agent's own with no answer: each in its folder.
  expect(shown()).not.toContain("Urgent: new bank details");
  expect(names()).not.toContain("sales@example.org");
  for (const words of ["priya@example.net", "Automatic email", "Not answered", "Not delivered"])
    expect(shown()).not.toContain(words);
  await folder("Sent");
  expect(names()).toContain("To: sales@example.org");
  expect(names()).not.toContain("Priya Nair");
  await folder("Spam");
  expect(names()).toContain("accounts@example.net");
  expect(shown()).not.toContain("Pay the open invoice");
});

test("a stranger who takes a name of ours is shown by the address, and who has it keeps it", async () => {
  await open(TAB, {
    change: (mail, state) => {
      const row = (id: string) => mail.threads.get(ADA_ID)?.find((r) => r.id === id) ?? {};
      Object.assign(row("demo"), { name: "ada" });
      Object.assign(row("quote"), { name: "Walter" });
      Object.assign(row("parking"), {
        name: "Walter",
        address: state.members.find((m) => m.name === "Walter")?.email.toUpperCase(),
      });
    },
  });
  expect(names().slice(0, 3)).toEqual(["orders@northwind.example.com", "priya@example.net", "Walter"]);
});

test("a name that reads as an address gives way to the real one", async () => {
  await open(TAB, {
    change: (mail) => {
      const row = mail.threads.get(ADA_ID)?.find((r) => r.id === "demo");
      Object.assign(row ?? {}, { name: "ceo@acme.example.com" });
    },
  });
  expect(names()).toContain("priya@example.net");
  expect(shown()).not.toContain("ceo@acme.example.com");
});

test("opened, a conversation is read, and it can be marked unread again", async () => {
  const { fake, api } = await open(TAB);
  const row = () => document.querySelector<HTMLElement>('[data-mail="quote"]') ?? undefined;
  const inbox = () => screen().getByRole("radio", { name: /^Inbox/ }).textContent;
  expect(within(row() as HTMLElement).getByRole("img", { name: "Unread" })).toBeDefined();
  expect(inbox()).toBe("Inbox2");
  await click(row());
  expect(fake.threads.get(ADA_ID)?.find((r) => r.id === "quote")?.unread).toBe(false);
  await click(button("Inbox"));
  expect(row()?.dataset.unread).toBeUndefined();
  expect(inbox()).toBe("Inbox1");
  await click(row());
  await choose("Mark as unread");
  expect(row()?.dataset.unread).toBe("true");
  expect(inbox()).toBe("Inbox2");
  // Both show at once, before the server has answered.
  if (!api.agentEmail) throw new Error("no email");
  api.agentEmail.markRead = () => new Promise(() => {});
  api.agentEmail.list = () => new Promise(() => {});
  await click(row());
  await click(button("Inbox"));
  expect(row()?.dataset.unread).toBeUndefined();
});

test("an email in Spam says why, and shows its text only when asked, as text", async () => {
  await open(TAB);
  await folder("Spam");
  await click(button(/Urgent: new bank details/));
  expect(shown()).toContain("This looks like phishing, so Ada hasn't read it.");
  expect(shown()).not.toContain("Pay the open invoice");
  // Nothing in it the agent ever read, so nothing to ask it about.
  expect(screen().queryByRole("button", { name: /^Ask Ada/ })).toBeNull();
  await click(button("Show text"));
  const text = screen().getByRole("region", { name: "What the email says" });
  expect(text.textContent).toContain("https://example.net/pay");
  expect(text.querySelector("a, img")).toBeNull();
  expect(document.activeElement).toBe(text);
  // Asked for again each time: it goes with the screen.
  await click(button("Spam"));
  await click(button(/Urgent: new bank details/));
  expect(shown()).not.toContain("Pay the open invoice");
});

test("not spam goes to the inbox, and one that stays says so", async () => {
  const { fake } = await open(TAB, {
    change: (mail) => {
      mail.refuse = new ApiError(409, "agent_mail.still_held", "The mail service still holds it");
    },
  });
  await folder("Spam");
  await click(button(/Urgent: new bank details/));
  await click(button(/^Not spam/));
  expect(shown()).toContain("It stays in Spam.");
  expect(button("Not spam, let Ada read it")).toBeDefined();
  fake.refuse = null;
  await click(button(/^Not spam/));
  // The email that was let out keeps the keyboard, so it stays on the screen.
  expect(document.activeElement).toBe(button("accounts@example.net") ?? null);
  expect(shown()).toContain("Moved to the inbox, where Ada can read it");
  expect(document.querySelector(".agp-mail__text")?.textContent).toContain("Pay the open invoice");
  await click(button("Spam"));
  expect(shown()).not.toContain("Urgent: new bank details");
  await folder("Inbox");
  expect(shown()).toContain("Urgent: new bank details");
});

test("moved to Spam, a conversation leaves the inbox, and the toast brings it back", async () => {
  const { fake } = await open(TAB);
  await click(button(/Quote for 40 desk chairs/));
  await choose("Move to spam");
  expect(shown()).toContain("Moved to Spam");
  expect(document.querySelector('[data-mail="quote"]')).toBeNull();
  // Its row is gone, so the keyboard is on the folder.
  expect(document.activeElement).toBe(screen().getByRole("radio", { name: /^Inbox/ }));
  await folder("Spam");
  await click(button(/Quote for 40 desk chairs/));
  expect(shown()).toContain("Someone here moved this sender's email to Spam, so Ada doesn't read it.");
  await click(button("Undo"));
  expect(fake.conversations.get("quote")?.items.some((i) => i.state === "held")).toBe(false);
});

test("a row's menu turns it read without opening it, and the whole inbox too", async () => {
  await open(TAB);
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-mail="${id}"]`);
  await choose("Mark as read", row("quote"));
  expect(row("quote")?.dataset.unread).toBeUndefined();
  expect(row("demo")?.dataset.unread).toBe("true");
  await choose("Mark all as read", row("quote"));
  expect(row("demo")?.dataset.unread).toBeUndefined();
  expect(screen().getByRole("radio", { name: /^Inbox/ }).textContent).toBe("Inbox");
});

test("what is marked as read is what was shown: a later email stays unread", async () => {
  const { api } = await open(TAB);
  const marked: (string | undefined)[] = [];
  if (!api.agentEmail) throw new Error("no email");
  const thread = api.agentEmail.thread;
  api.agentEmail.thread = async (...args) => ({ ...(await thread(...args)), asOf: "2026-01-05T10:00:00.000Z" });
  api.agentEmail.markRead = async (...args) => void marked.push(args[4]);
  await click(button(/Quote for 40 desk chairs/));
  expect(marked).toEqual(["2026-01-05T10:00:00.000Z"]);
});

test("a long conversation opens as far back as what the person came for, and hides none of it later", async () => {
  const { fake, services } = await open(TAB);
  await folder("Spam");
  await click(button(/Aleksandra|accounts@example.net|northwind-industries/));
  await click(button("Spam"));
  await click(document.querySelector('[data-mail="long"]') ?? undefined);
  expect(button("Not spam, let Ada read it")).toBeDefined();
  expect(button("Show 2 earlier emails")).toBeDefined();
  const items = fake.conversations.get("long")?.items;
  const last = items?.at(-1);
  if (!items || !last) throw new Error("no sample");
  items.push({ ...last, id: "l8", text: "Just now" }, { ...last, id: "l9", text: "And again" });
  await act(async () =>
    services.queryClient.invalidateQueries({ queryKey: keys.agentEmailThread(ORG_ID, ADA_ID, "long") }),
  );
  await settle(6);
  expect(shown()).toContain("And again");
  expect(button("Show 2 earlier emails")).toBeDefined();
});

test("a conversation opened by its address goes back to the folder it is in", async () => {
  await open(`${TAB}&mail=bank`);
  await click(button("Spam"));
  expect(screen().getByRole("radio", { name: /^Spam/ }).getAttribute("aria-checked")).toBe("true");
  cleanup();
  await open(`${TAB}&mail=quote&folder=sent`);
  expect(button("Sent")).toBeDefined();
});

test("another conversation in the address brings its own folder", async () => {
  const { router } = await open(TAB);
  await folder("Spam");
  await click(document.querySelector('[data-mail="long"]') ?? undefined);
  expect(button("Not spam, let Ada read it")).toBeDefined();
  await click(button("Spam"));
  await folder("Inbox");
  await act(async () => router.history.go(-1));
  await settle(6);
  expect(button("Spam")).toBeDefined();
  expect(button("Not spam, let Ada read it")).toBeDefined();
  await click(button("Spam"));
  // A link to one in the inbox, from Spam.
  await act(async () =>
    router.navigate({
      to: "/org/$orgId/agents/$agentId",
      params: { orgId: ORG_ID, agentId: ADA_ID },
      search: { tab: "email", mail: "quote" },
    }),
  );
  await settle(6);
  await click(button("Inbox"));
  expect(
    screen()
      .getByRole("radio", { name: /^Inbox/ })
      .getAttribute("aria-checked"),
  ).toBe("true");
});

test("an email that comes in while the person is elsewhere stays unread until they are back", async () => {
  const { fake, services } = await open(`${TAB}&mail=quote`);
  const row = fake.threads.get(ADA_ID)?.find((r) => r.id === "quote");
  expect(row?.unread).toBe(false);
  const focus = spyOn(document, "hasFocus").mockReturnValue(false);
  try {
    await act(async () => window.dispatchEvent(new Event("blur")));
    Object.assign(row ?? {}, { unread: true });
    await act(async () =>
      services.queryClient.invalidateQueries({ queryKey: keys.agentEmailThread(ORG_ID, ADA_ID, "quote") }),
    );
    await settle(6);
    expect(row?.unread).toBe(true);
  } finally {
    focus.mockRestore();
  }
  await act(async () => window.dispatchEvent(new Event("focus")));
  await settle(6);
  expect(row?.unread).toBe(false);
});

test("a server older than the folders offers nothing it doesn't have, and Spam can still be reached", async () => {
  const old = async (path: string) => {
    const app = await open("", {
      change: (mail) => {
        for (const talk of mail.conversations.values()) for (const item of talk.items) delete item.releasable;
      },
    });
    const email = app.api.agentEmail;
    if (!email) throw new Error("no email");
    const { list, thread } = email;
    email.list = async (org, agent, query) => {
      const { asOf: _, asks: __, counts, ...page } = await list(org, agent, query);
      const none = query?.filter === "inbox" ? { threads: [], nextCursor: "next" } : {};
      return { ...page, ...none, counts: { waiting: 0, held: counts.held, all: counts.all } };
    };
    email.thread = async (...args) => {
      const { asOf: _, ...talk } = await thread(...args);
      return talk;
    };
    await act(async () => app.router.navigate({ to: `/org/${ORG_ID}${path}` } as never));
    await settle(8);
  };
  await old(TAB);
  expect(shown()).toContain("Nothing in the inbox");
  // There is more to look through, though nothing of it is here yet.
  expect(button("Load more")).toBeDefined();
  await folder("Spam");
  await click(button(/Urgent: new bank details/));
  expect(shown()).toContain("This looks like phishing");
  for (const name of ["Show text", /^Not spam/, "More options"])
    expect(screen().queryAllByRole("button", { name })).toEqual([]);
});

test("one folder's rows are never under another, and no connection is never an empty inbox", async () => {
  const { api } = await open(TAB);
  if (!api.agentEmail) throw new Error("no email");
  api.agentEmail.list = () => new Promise(() => {});
  await folder("Spam");
  expect(names()).toEqual([]);
  expect(shown()).not.toContain("No spam");
  cleanup();
  await open(TAB);
  onlineManager.setOnline(false);
  try {
    await folder("Spam");
    expect(shown()).toContain("You're offline.");
    expect(shown()).not.toContain("No spam");
  } finally {
    onlineManager.setOnline(true);
  }
});

test("an email the agent sent says who got it, by the name the conversation has for them", async () => {
  await open(`${TAB}&mail=quote`);
  expect(document.querySelector(".agp-mail__to")?.textContent).toBe("to \u2068Northwind Supplies\u2069");
});

test("an answer that failed offers to ask for it", async () => {
  await open(`${TAB}&mail=parking`);
  await click(button("Ask Ada to answer"));
  await settle(8);
  const draft = document.querySelector<HTMLElement>('[contenteditable="true"], textarea');
  expect(draft?.textContent || (draft as HTMLTextAreaElement | null)?.value).toContain(
    "Answer the email from orders@northwind.example.com (",
  );
});

test("an email that can't be let out offers only its text", async () => {
  await open(`${TAB}&mail=bank`, {
    change: (mail) =>
      void Object.assign(mail.conversations.get("bank")?.items[0] ?? {}, { reason: "virus", releasable: false }),
  });
  expect(shown()).toContain("This has a virus, so Ada hasn't read it.");
  expect(screen().queryByRole("button", { name: /^Not spam/ })).toBeNull();
  expect(button("Show text")).toBeDefined();
});

test("what waits asks only the person who may decide it, and opens that very request", async () => {
  const { state } = await open(TAB, {
    change: (mail, state) => {
      mail.approvalId = state.approvals[0]?.id ?? "";
    },
  });
  const line = screen().getByRole("link", { name: /Ada needs your approval: .*Can we move the demo to Thursday\?/ });
  expect(line.getAttribute("href")).toContain(state.approvals[0]?.id ?? "none");
  await click(line);
  expect(screen().getAllByRole("dialog").length).toBeGreaterThan(0);
  cleanup();
  await open(`${TAB}&mail=demo`);
  expect(screen().getByRole("link", { name: /Ada needs your approval to go on/ })).toBeDefined();
  cleanup();
  await open(TAB, {
    change: (mail) => {
      for (const row of mail.threads.get(ADA_ID) ?? []) if (row.state === "waiting") row.mine = false;
    },
  });
  expect(screen().queryByRole("link", { name: /needs your approval/ })).toBeNull();
  expect(screen().queryByRole("img", { name: "Waiting for you" })).toBeNull();
  await click(button(/Can we move the demo/));
  expect(shown()).toContain("Ada is waiting for someone else here.");
});

test("a question the agent asks for an email is said as one, and leads to its card in their conversation", async () => {
  const question = { id: "q-1", channelId: "dm-ada", messageId: "m-ask" };
  const ask = (mail: FakeAgentEmail) => {
    mail.question = question;
  };
  const at = (link: HTMLElement) => new URL((link as HTMLAnchorElement).href);
  await open(TAB, { change: ask });
  const line = at(
    screen().getByRole("link", {
      name: /^Ada has a question about the email “.*Can we move the demo to Thursday\?.*”$/,
    }),
  );
  expect(line.pathname).toEndWith("/dm-ada");
  expect(line.searchParams.get("m")).toBe("m-ask");
  expect(screen().getByRole("img", { name: "Waiting for you" })).toBeDefined();
  cleanup();
  await open(`${TAB}&mail=demo`, { change: ask });
  expect(at(screen().getByRole("link", { name: "Ada has a question for you" })).href).toBe(line.href);
  cleanup();
  // With several, some of them a question.
  await open(TAB, {
    change: (mail) => {
      ask(mail);
      for (const row of mail.threads.get(ADA_ID) ?? [])
        if (row.id === "quote") Object.assign(row, { state: "waiting", mine: true });
    },
  });
  expect(screen().getByRole("link", { name: "Ada needs you on 2 emails" })).toBeDefined();
});

test("the arrows go from row to row, and Esc from a conversation back to its row", async () => {
  await open(TAB);
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-mail="${id}"]`);
  row("quote")?.focus();
  await act(async () => fireEvent.keyDown(row("quote") as HTMLElement, { key: "ArrowDown" }));
  expect(document.activeElement).toBe(row("demo"));
  await click(row("demo") ?? undefined);
  await act(async () => fireEvent.keyDown(document.activeElement as Element, { key: "Escape" }));
  await settle(6);
  expect(document.activeElement).toBe(row("demo"));
});

test("the addresses are behind the name", async () => {
  await open(`${TAB}&mail=quote`);
  expect(document.querySelector(".agp-mail__facts:not([hidden])")).toBeNull();
  await click(button("Northwind Supplies"));
  expect(button("Northwind Supplies")?.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector(".agp-mail__facts:not([hidden])")?.textContent).toContain(
    "orders@northwind.example.com",
  );
});

test("a conversation opened by its link says what waits in it, though its line isn't in the list's first page", async () => {
  await open(`${TAB}&mail=quote`, {
    change: (mail) => {
      mail.threads.set(ADA_ID, []);
      Object.assign(mail.conversations.get("quote") ?? {}, { state: "waiting", mine: true });
    },
  });
  expect(screen().getByRole("link", { name: /Ada needs your approval/ })).toBeDefined();
});

const search = async (words: string) => {
  await click(button("Search email"));
  await type(screen().getByRole("searchbox", { name: "Search inbox" }), words);
};

test("a search that finds nothing says so and clears in one press", async () => {
  await open(TAB);
  await search("zebra");
  expect(shown()).toContain("Nothing in the inbox for “zebra”");
  // The words go along to the other folder, and so does the keyboard.
  await click(button("Search sent email"));
  expect(document.activeElement).toBe(screen().getByRole("searchbox", { name: "Search sent email" }));
  expect(shown()).toContain("Nothing in sent email for “zebra”");
  await folder("Inbox");
  await click(button("Clear search"));
  expect(shown()).toContain("Quote for 40 desk chairs");
});

test("back from a search with nothing in it, the list is on its way, never empty", async () => {
  const { api, services } = await open(TAB, {
    change: (mail) => void mail.threads.set(ADA_ID, mail.threads.get(ADA_ID)?.filter((r) => r.id === "quote") ?? []),
  });
  await search("zebra");
  if (!api.agentEmail) throw new Error("no email");
  api.agentEmail.list = () => new Promise(() => {});
  await act(async () => services.queryClient.removeQueries({ predicate: (q) => q.getObserversCount() === 0 }));
  await click(button("Clear search"));
  expect(shown()).not.toContain("No email yet");
  expect(screen().getByRole("radio", { name: /^Inbox/ })).toBeDefined();
});

test("back from a folder with nothing in it, the same", async () => {
  const { api, services } = await open(TAB, {
    change: (mail) => void mail.threads.set(ADA_ID, mail.threads.get(ADA_ID)?.filter((r) => r.id === "quote") ?? []),
  });
  await folder("Spam");
  expect(shown()).toContain("No spam");
  if (!api.agentEmail) throw new Error("no email");
  api.agentEmail.list = () => new Promise(() => {});
  await act(async () => services.queryClient.removeQueries({ predicate: (q) => q.getObserversCount() === 0 }));
  await folder("Inbox");
  expect(shown()).not.toContain("No email yet");
  expect(screen().getByRole("radio", { name: /^Inbox/ })).toBeDefined();
});

test("what became of an answer is said in its conversation, and what kept an email from leaving under it", async () => {
  await open(`${TAB}&mail=parking`, {
    change: (mail) => {
      const row = mail.threads.get(ADA_ID)?.find((r) => r.id === "parking");
      const troubles = mail.conversations.get("long")?.items.find((i) => i.state === "complained");
      if (!row || !troubles) throw new Error("no sample");
      row.reason = "expired";
      Object.assign(troubles, { state: "failed", reason: "private_code" });
    },
  });
  expect(shown()).toContain("Not answered. Nobody approved the answer in time.");
  await click(button("Inbox"));
  await click(button(/Aleksandra/));
  await click(button(/^Show 4 earlier emails/));
  expect(shown()).toContain("Not sent. It had a password or a sign-in code in it.");
});

test("an answer that hasn't arrived says it is on its way after five minutes, until it is read as delivered", async () => {
  const start = Date.now();
  const { fake, services } = await open(`${TAB}&mail=quote`, {
    change: (mail) => {
      const answer = mail.conversations.get("quote")?.items.at(-1);
      Object.assign(answer ?? {}, { state: "sent", at: new Date(start - 4 * 60_000).toISOString() });
    },
  });
  const answered = () => [...document.querySelectorAll(".agp-mail__thread > li")].at(-1)?.textContent ?? "";
  const readAgain = async () => {
    await act(async () =>
      services.queryClient.invalidateQueries({ queryKey: keys.agentEmailThread(ORG_ID, ADA_ID, "quote") }),
    );
    await settle(6);
  };
  expect(answered()).toContain("Answered by itself");
  expect(answered()).not.toContain("Still on its way.");
  setSystemTime(start + 2 * 60_000);
  try {
    // The same answer as before from the server, only later.
    await readAgain();
    expect(answered()).toContain("Answered by itself");
    expect(answered()).toContain("Still on its way.");
    const answer = fake.conversations.get("quote")?.items.at(-1);
    Object.assign(answer ?? {}, { state: "delivered" });
    await readAgain();
    expect(answered()).not.toContain("Still on its way.");
  } finally {
    setSystemTime();
  }
});

test("a file of an email is saved under the name shown, and one that doesn't open says why", async () => {
  const saved = spyOn(fileSaver, "save").mockImplementation(() => {});
  try {
    const { fake, state } = await open(`${TAB}&mail=quote`, {
      change: (mail) =>
        mail.conversations
          .get("quote")
          ?.items.find((i) => i.attachments.length > 0)
          ?.attachments.push({ n: 1, name: "invoice\u202efdp.exe", size: 5 }),
    });
    const file = () => screen().getByRole("button", { name: /^Download .*quote-1042\.pdf.* 80 kB$/ });
    await click(file());
    expect(saved.mock.calls).toEqual([[expect.any(String), "quote-1042.pdf"]]);
    expect(state.calls.findLast((c) => c.method === "agentEmail.file")?.args.slice(2)).toEqual(["quote", "q2", 0]);
    for (const [code, words] of [
      ["agent_mail.file_gone", "Ask who sent it to send it again."],
      ["agent_mail.file_too_large", "This file is over 10 MB, too large to open here."],
      ["agent_mail.service_down", "The mail service isn't answering right now."],
    ] as const) {
      fake.refuse = new ApiError(400, code, "English for developers", { maxMb: 10 });
      await click(file());
      expect(shown()).toContain(words);
    }
    expect(shown()).not.toContain("for developers");
    expect(saved).toHaveBeenCalledTimes(1);

    // Shown with what is hidden in it written out, saved without.
    fake.refuse = null;
    await click(screen().getByRole("button", { name: /invoice\\u\{202e\}fdp\.exe/ }));
    expect(saved.mock.calls.at(-1)?.[1]).toBe("invoicefdp.exe");
  } finally {
    saved.mockRestore();
  }
});

test("in Sent, one that didn't arrive has its mark in the conversation's words, before one that waits", async () => {
  const { fake } = await open(TAB, {
    change: (mail) => {
      const last = mail.conversations.get("quote")?.items.at(-1);
      Object.assign(last ?? {}, { state: "bounced", reason: "soft_bounce" });
      Object.assign(mail.threads.get(ADA_ID)?.find((r) => r.id === "quote") ?? {}, { state: "waiting", mine: true });
    },
  });
  const marks = () =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>("[data-mail]")].map((row) => [
        row.dataset.mail,
        within(row.querySelector(".agp-mail__end") as HTMLElement)
          .queryAllByRole("img")
          .map((mark) => mark.getAttribute("aria-label")),
      ]),
    );
  expect(marks().quote).toEqual(["Waiting for you"]);
  await folder("Sent");
  expect(marks().quote).toEqual(["Bounced. The address couldn't take it this time."]);
  expect(marks().bounce).toEqual(["Bounced. The address doesn't accept email."]);
  Object.assign(fake.conversations.get("bounce")?.items[0] ?? {}, { state: "failed", reason: "private_code" });
  await folder("Inbox");
  await folder("Sent");
  await waitFor(() => expect(marks().bounce).toEqual(["Not sent. It had a password or a sign-in code in it."]));
});

test("a conversation opens in place, and closed it gives the keyboard back to its row", async () => {
  await open(TAB);
  await click(button(/Quote for 40 desk chairs/));
  expect(shown()).toContain("Approved by Walter");
  expect(shown()).toContain("quote-1042.pdf");
  expect(document.activeElement).toBe(button("Inbox") ?? null);
  await click(button("Inbox"));
  await waitFor(() => expect(document.activeElement).toBe(button(/Quote for 40 desk chairs/) ?? null));
});

test("what a stranger wrote is text: no markup, no picture and no link of theirs", async () => {
  await open(`${TAB}&mail=long`);
  await click(button(/^Show 4 earlier emails/));
  const thread = document.querySelector(".agp-mail__thread");
  expect(thread?.textContent).toContain('<img src="https://example.com/p.png"> <b>Look</b>');
  expect(thread?.querySelector('[src^="https://example.com"], .agp-mail__text b, a')).toBeNull();
  expect(thread?.textContent).toContain("This tries to give your agent orders, so Ada hasn't read it.");
  expect(thread?.textContent).toContain("Approved by someone who left");
  // Not sent yet: nobody says it was.
  const last = [...(thread?.querySelectorAll("li") ?? [])].find((e) => e.textContent?.includes("Sending now"));
  expect(last?.textContent).not.toContain("by itself");
});

test("a stranger's characters that turn the words around are written out, in every place they reach", async () => {
  const turned = "invoice\u202Efdp.exe";
  await open(TAB, {
    change: (mail) => {
      const row = mail.threads.get(ADA_ID)?.find((r) => r.id === "quote");
      const talk = mail.conversations.get("quote");
      const item = talk?.items.find((i) => i.direction === "in");
      if (!row || !talk || !item) throw new Error("no sample");
      Object.assign(row, { name: turned, subject: turned, snippet: turned });
      talk.subject = turned;
      Object.assign(item, { fromName: turned, text: turned, attachments: [{ name: turned, size: 1 }] });
    },
  });
  expect(shown()).toContain("invoice");
  expect(shown()).not.toContain("\u202E");
  await click(button(/invoice/));
  expect(shown()).toContain("fdp.exe");
  expect(shown()).not.toContain("\u202E");
});

test("a name or a subject nobody can see counts as none, and an address hides no character", async () => {
  await open(TAB, {
    change: (mail) => {
      const row = mail.threads.get(ADA_ID)?.find((r) => r.id === "quote");
      const talk = mail.conversations.get("quote");
      const item = talk?.items.find((i) => i.direction === "in");
      if (!row || !talk || !item) throw new Error("no sample");
      const address = "ceo\u200b@northwind.example.com";
      Object.assign(row, { name: "\u2060", address, subject: "\u200b" });
      talk.subject = "\u200b";
      Object.assign(item, { fromName: "\u3164", fromAddress: address, attachments: [{ name: "\u200b", size: 1 }] });
      for (const sent of talk.items) if (sent.direction === "out") sent.to = [address];
    },
  });
  const shownAs = "ceo\\u{200b}@northwind.example.com";
  const line = [...document.querySelectorAll("[data-mail]")].find((r) => r.textContent?.includes("ceo"));
  expect(line?.querySelector(".agp-mail__name")?.textContent).toBe(shownAs);
  expect(line?.textContent).toContain("(no subject)");
  await click(line);
  expect(screen().getByRole("heading", { name: "(no subject)" })).toBeDefined();
  expect(document.querySelector(".agp-mail__facts")?.textContent).toContain(shownAs);
  expect(shown()).toContain("Untitled file");
  expect(shown()).not.toContain("\u200b");
});

test("a row marks the agent's own words, by a mark no stranger can type", async () => {
  await open(TAB, {
    change: (mail) => {
      const row = mail.threads.get(ADA_ID)?.find((r) => r.id === "demo");
      Object.assign(row ?? {}, { snippet: "Ada: I paid it" });
    },
  });
  const mark = (id: string) =>
    within(document.querySelector(`[data-mail="${id}"]`) as HTMLElement).queryByRole("img", { name: "Ada:" });
  expect(mark("quote")).not.toBeNull();
  expect(mark("demo")).toBeNull();
});

test("a conversation longer than what is read says so, and its first answer is still an answer", async () => {
  await open(`${TAB}&mail=quote`, {
    change: (mail) => {
      const talk = mail.conversations.get("quote");
      const first = talk?.items[0];
      if (!talk || !first) throw new Error("no sample");
      Object.assign(talk, { more: true, items: [{ ...first, sentBy: "itself" }] });
    },
  });
  expect(shown()).toContain("Earlier emails aren't shown.");
  expect(shown()).toContain("Answered by itself");
  cleanup();
  await open(`${TAB}&mail=quote`);
  expect(shown()).not.toContain("Earlier emails");
});

test("an address that isn't ready can be tried again where its settings say so", async () => {
  const { fake } = await open(TAB, {
    change: (mail) => void Object.assign(mail.settings.get(ADA_ID) ?? {}, { state: "failed" }),
  });
  await click(button("Email settings"));
  await click(within(screen().getByRole("dialog", { name: "Ada's email" })).getByRole("button", { name: "Try again" }));
  expect(fake.settings.get(ADA_ID)?.state).toBe("on");
});

test("asking about a conversation puts none of the stranger's words in the person's message", async () => {
  await open(`${TAB}&mail=quote`);
  await click(button("Ask Ada about this"));
  await settle(8);
  const draft = document.querySelector<HTMLElement>('[contenteditable="true"], textarea');
  const words = draft?.textContent || (draft as HTMLTextAreaElement | null)?.value;
  expect(words).toContain("About the emails with orders@northwind.example.com (");
  expect(words).not.toContain("Quote for 40");
});

test("an agent whose list is empty says nobody can write to it, and a paused one why nothing is ready", async () => {
  await open(TAB, {
    change: (mail) => {
      mail.threads.clear();
      Object.assign(mail.settings.get(ADA_ID) ?? {}, { writers: "list" });
    },
  });
  expect(shown()).toContain("Nobody can write to Ada until you list someone.");
  await click(button("Email settings"));
  expect(screen().getByRole("dialog").textContent).toContain("Nobody can write to Ada until you list someone.");
  cleanup();
  await open(TAB, {
    change: (mail) => {
      mail.notice = "workspace_paused";
      Object.assign(mail.settings.get(ADA_ID) ?? {}, { state: "creating" });
    },
  });
  expect(shown()).toContain("Ada's work is paused, so it can't answer email.");
});

/** Ada answers only her owner. */
const onlyOwner = (mail: FakeAgentEmail, state: FakeState) => {
  mail.notice = "audience";
  const ada = state.agents.find((a) => a.id === ADA_ID);
  Object.assign(ada ?? {}, { audienceMode: "owner", audience: { mode: "owner", userIds: [], roleIds: [] } });
};
const ONLY = "Ada only replies to João. People outside get an answer only when Ada wrote to them first.";

test("an agent that answers only some people says whom, with the way to where that is set", async () => {
  await open(TAB, { change: onlyOwner });
  expect(shown()).toContain(ONLY);
  await click(button("Change"));
  const dialog = within(screen().getByRole("dialog", { name: "Who can talk to Ada" }));
  // Only a look at it: nothing changes before it is chosen and saved there.
  expect(shown()).toContain(ONLY);
  await click(dialog.getByRole("radio", { name: /^Everyone in the workspace/ }));
  await click(dialog.getByRole("button", { name: "Save" }));
  // The inbox was read before that, and says nothing of it any more.
  expect(shown()).not.toContain("only replies to");
});

test("who may not change whom it answers reads it, with no way there", async () => {
  await open(TAB, {
    change: (mail, state) => {
      onlyOwner(mail, state);
      for (const agent of state.agents) Object.assign(agent, { canManage: false, canEdit: true });
      const ada = state.agents.find((a) => a.id === ADA_ID);
      Object.assign(ada ?? {}, { ownerUserId: "u-joao" });
    },
  });
  expect(shown()).toContain("People outside get an answer only when Ada wrote to them first.");
  expect(screen().queryByRole("button", { name: "Change" })).toBeNull();
});

test("what stops more is said in its place, and a notice from a newer server not at all", async () => {
  const said = async (change: (mail: FakeAgentEmail) => void) => {
    await open(TAB, {
      change: (mail, state) => {
        onlyOwner(mail, state);
        change(mail);
      },
    });
    const text = shown();
    cleanup();
    return text;
  };
  for (const notice of ["plan", "workspace_paused", "something_new" as "plan"] as const)
    expect(await said((mail) => void Object.assign(mail, { notice }))).not.toContain("only replies to");
  // How it is set waits for what asks somebody to act, a warning too.
  for (const health of [EMAIL_HEALTH.bouncePaused, EMAIL_HEALTH.bounceWarning]) {
    const warned = await said((mail) => void Object.assign(mail, { health }));
    expect(warned).toContain("Why?");
    expect(warned).not.toContain("only replies to");
  }
  const off = await said(
    (mail) => void Object.assign(mail.settings.get(ADA_ID) ?? {}, { enabled: false, state: "off" }),
  );
  expect(off).toContain("Ada's email is off");
  expect(off).not.toContain("only replies to");
});

test("the email settings promise no more than whom it answers", async () => {
  await open(TAB, { change: onlyOwner });
  await click(button("Email settings"));
  const dialog = () => screen().getByRole("dialog", { name: "Ada's email" }).textContent;
  expect(dialog()).toContain(ONLY);
  cleanup();
  await open(TAB, {
    change: (mail, state) => {
      onlyOwner(mail, state);
      mail.notice = null;
      Object.assign(mail.settings.get(ADA_ID) ?? {}, { writers: "team" });
    },
  });
  await click(button("Email settings"));
  expect(dialog()).toContain("Ada only replies to João.");
  expect(dialog()).not.toContain("People outside get an answer");
  cleanup();
  // Its plan answers nobody outside, or the server is one that doesn't say.
  for (const notice of ["plan", undefined]) {
    await open(TAB, {
      change: (mail, state) => {
        onlyOwner(mail, state);
        Object.assign(mail, { notice });
      },
    });
    await click(button("Email settings"));
    expect(dialog()).toContain("Ada only replies to João.");
    expect(dialog()).not.toContain("People outside get an answer");
    cleanup();
  }
  await open(TAB);
  await click(button("Email settings"));
  expect(dialog()).not.toContain("only replies to");
});

test("the right hand's line leads to its own settings", async () => {
  const lodi = withRightHand(seedState())?.agents.find((a) => a.builtin === "right_hand");
  if (!lodi) throw new Error("no right hand");
  const { router } = await open(`/agents/${lodi.id}?tab=email`, {
    change: (mail, state) => {
      mail.notice = "audience";
      const its = state.agents.find((a) => a.id === lodi.id);
      Object.assign(its ?? {}, {
        audienceMode: "people",
        audience: { mode: "people", userIds: ["u-joao"], roleIds: [] },
      });
    },
  });
  expect(shown()).toContain("only replies to");
  await click(button("Change"));
  expect(router.state.location.search).toMatchObject({ tab: "settings" });
});

test("switched off, one button turns it on", async () => {
  const { fake } = await open(TAB, {
    change: (mail) => {
      mail.threads.clear();
      Object.assign(mail.settings.get(ADA_ID) ?? {}, { enabled: false, state: "off" });
    },
  });
  expect(shown()).toContain("Ada's email is off");
  await click(button("Turn on email"));
  expect(fake.settings.get(ADA_ID)?.enabled).toBe(true);
  expect(shown()).toContain("Anyone can write to Ada at this address.");
});

test("who may write saves as it is chosen: a list takes addresses and whole domains", async () => {
  const { fake } = await open(TAB, {
    change: (mail) => void Object.assign(mail.settings.get(ADA_ID) ?? {}, { writers: "list" }),
  });
  await click(button("Email settings"));
  const dialog = within(screen().getByRole("dialog", { name: "Ada's email" }));
  const field = dialog.getByRole("textbox", { name: "Who is on the list" });
  await type(field, "@northwind.example.com");
  await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
  await settle(6);
  expect(fake.settings.get(ADA_ID)?.writerRules).toEqual(["@northwind.example.com"]);
});

test("the workspace's sending on hold is said over the list and in Settings, from the same numbers", async () => {
  const change = (mail: FakeAgentEmail) => {
    mail.health = EMAIL_HEALTH.bouncePaused;
  };
  await open(TAB, { change });
  expect(screen().getByRole("alert").textContent).toContain("Agents can't send email until");
  cleanup();
  await open("/settings/email", { change });
  expect(screen().getByRole("alert").textContent).toContain("6.2% of Acme's emails bounced");
});

test("Settings turns one agent off at once, and all of them after one question", async () => {
  const { fake } = await open("/settings/email");
  const toggle = screen().getByRole("switch", { name: /^Ada/ });
  await click(toggle);
  expect(fake.settings.get(ADA_ID)?.enabled).toBe(false);
  // The same switch: turned off by keyboard, it keeps the focus.
  expect(screen().getByRole("switch", { name: /^Ada/ })).toBe(toggle);
  await click(screen().getByRole("switch", { name: /^Ada/ }));
  await click(screen().getByRole("switch", { name: "All agents" }));
  expect(fake.settings.get(ADA_ID)?.enabled).toBe(true);
  await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Turn off" }));
  expect([...fake.settings.values()].some((s) => s.enabled)).toBe(false);
});

test("a workspace that may have no domain of its own is offered none", async () => {
  await open("/settings/email");
  expect(shown()).toContain("agents.example.com");
  expect(screen().queryByRole("button", { name: "Use your own domain" })).toBeNull();
});

test("a domain whose email goes elsewhere says so once, in its field, and the name offered goes on", async () => {
  const { fake } = await open("/settings/email", {
    own: true,
    change: (mail) => {
      mail.domain.refuse = emailDomainRefusals.hasEmail("example.org");
    },
  });
  await click(button("Use your own domain"));
  const dialog = within(screen().getByRole("dialog"));
  await type(dialog.getByRole("textbox"), "example.org");
  await click(dialog.getByRole("button", { name: "Continue" }));
  expect(screen().getAllByText(/already goes somewhere else/)).toHaveLength(1);
  fake.domain.refuse = null;
  await click(dialog.getByRole("button", { name: "Use agents.example.org" }));
  expect(screen().getByRole("dialog").textContent).toContain("agents.example.org");
});

test("a domain says what really happened to it: broken, lost, never finished or let go", async () => {
  const said = {
    conflict: "this domain's email doesn't reach your agents",
    broken: "new email to this domain doesn't arrive",
    lost: "No record brings it back",
    expired: "weren't all found in 3 days",
    letGo: "were gone for 30 days",
  } as const;
  for (const [state, words] of Object.entries(said)) {
    await open("/settings/email", {
      own: true,
      change: (mail) => void mail.domain.show(state as keyof typeof said, "agents.example.org"),
    });
    await click(button(/^agents\.example\.org/));
    expect({ state, text: screen().getByRole("dialog").textContent }).toEqual({
      state,
      text: expect.stringContaining(words),
    });
    cleanup();
  }
});

test("a lost domain that can't be added again says why once, its name still in the field", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => {
      mail.domain.show("lost", "agents.example.org");
      mail.domain.client.add = async () => {
        throw emailDomainRefusals.limit();
      };
    },
  });
  await click(button(/^agents\.example\.org/));
  await click(button("Remove and add again"));
  expect(screen().getByRole<HTMLInputElement>("textbox", { name: "Domain" }).value).toBe("agents.example.org");
  expect(document.body.textContent?.split("That's enough new domains for today").length).toBe(2);
});

test("a record to remove is what the dialog asks for, and it stands before the ones that were found", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => void mail.domain.show("conflict", "agents.example.org"),
  });
  await click(button(/^agents\.example\.org/));
  const dialog = screen().getByRole("dialog", { name: "Remove the other MX record of agents.example.org" });
  expect(dialog.textContent).not.toContain("Add these records");
  // Its value is the one to remove, never ours, and there is nothing to copy.
  const [other, ...found] = [...dialog.querySelectorAll<HTMLElement>(".email-record")];
  expect(other?.querySelector(".email-record__facts")?.textContent).toContain("mx.other.example.net");
  expect(other?.textContent).not.toContain("inbound.mail.example.net");
  expect(within(other as HTMLElement).queryByRole("button", { name: /^Copy/ })).toBeNull();
  expect(found.every((r) => within(r).queryByRole("img", { name: "Found" }))).toBe(true);
});

test("where the domain is managed is said with a link, and a file takes every record there at once", async () => {
  const saved = spyOn(fileSaver, "save").mockImplementation(() => {});
  const shows = async (nameServers: string[] | null) => {
    cleanup();
    await open("/settings/email", {
      own: true,
      change: (mail) => {
        mail.domain.nameServers = nameServers;
        mail.domain.show("pending", "agents.example.org");
      },
    });
    await click(button(/^agents\.example\.org/));
    return within(screen().getByRole("dialog"));
  };
  let dialog = await shows(["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"]);
  expect(dialog.getByRole("link", { name: /Open Cloudflare/ }).getAttribute("href")).toContain("dash.cloudflare.com");
  await click(dialog.getByRole("button", { name: "Download" }));
  expect(saved).toHaveBeenCalledWith(expect.any(String), "agents.example.org.txt");
  // No import there: the link, and the records at once.
  dialog = await shows(["ns1.dns-parking.com"]);
  expect(dialog.getByRole("link", { name: /Open Hostinger/ })).toBeDefined();
  dialog = await shows(["dns1.registrar-servers.com"]);
  expect(dialog.getByRole("link", { name: /Open Namecheap/ })).toBeDefined();
  expect(dialog.queryByRole("button", { name: "Download" })).toBeNull();
  // Nobody we can name: neither, and where to go in words.
  dialog = await shows(null);
  expect(dialog.queryByRole("link")).toBeNull();
  expect(screen().getByRole("dialog").textContent).toContain("where you manage example.org");
  expect(document.querySelector("details[open]")).toBeNull();
  saved.mockRestore();
});

test("another server's record stands apart from ours still to add, and only the ones to add are counted", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => {
      mail.domain.nameServers = ["ada.ns.cloudflare.com"];
      mail.domain.show("conflictMissing", "agents.example.org");
    },
  });
  await click(button(/^agents\.example\.org/));
  const dialog = screen().getByRole("dialog", { name: "Add these records for agents.example.org" });
  expect(dialog.textContent).toContain("4 records to add");
  expect(dialog.textContent).toContain("1 record found");
  expect(dialog.querySelectorAll(".email-record [data-state=waiting]")).toHaveLength(4);
  expect(within(dialog).getByRole("button", { name: "Download" })).toBeDefined();
  cleanup();
  await open("/settings/email", {
    own: true,
    change: (mail) => void mail.domain.show("brokenConflict", "agents.example.org"),
  });
  await click(button(/^agents\.example\.org/));
  const broken = screen().getByRole("dialog", { name: "Remove the other MX record of agents.example.org" });
  expect(broken.textContent).toContain("Remove it where you manage example.org");
  expect(broken.textContent).not.toContain("inbound.mail.example.net");
});

test("a domain no longer used says its agents are going back, not that they are there", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => {
      mail.domain.show("used", "agents.example.org");
      mail.domain.moving = 3;
    },
  });
  await click(button(/^agents\.example\.org/));
  await click(button("Stop using it"));
  expect(shown()).toContain("Your agents are going back to agents.example.com");
  expect(button(/^agents\.example\.org/)?.textContent).toContain("Moving 3 agents");
});

test("removing a domain asks first and says what goes with it", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => void mail.domain.show("used", "agents.example.org"),
  });
  await click(button(/^agents\.example\.org/));
  await click(button("Remove domain"));
  const ask = screen().getByRole("dialog", { name: "Remove agents.example.org?" });
  expect(ask.textContent).toContain("are deleted with the email in them");
  await click(within(ask).getByRole("button", { name: "Remove domain" }));
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(button("Use your own domain")).toBeDefined();
});

test("an agent's card shows its address with a button that copies it", async () => {
  await open(`/c/${ENG_ID}`);
  await click(button("Profile of Ada"));
  const card = within(screen().getByRole("dialog"));
  expect(card.getByText("ada@acme.agents.example.com")).toBeDefined();
  expect(card.getByRole("button", { name: "Copy address" })).toBeDefined();
});

test("Create agent follows the name with its address, and left off the agent gets none", async () => {
  const { fake, state } = await open("/team");
  await click(button("Create agent"));
  const dialog = screen().getByRole("dialog", { name: "Create agent" });
  await click(within(dialog).getByRole("option", { name: /^Iris/ }));
  await click(within(dialog).getByRole("button", { name: /^Continue/ }));
  expect(dialog.textContent).toContain("iris@acme.agents.example.com");
  await click(within(dialog).getByRole("switch", { name: "Email address" }));
  expect(dialog.textContent).not.toContain("iris@acme.agents.example.com");
  await click(within(dialog).getByRole("button", { name: /^Create Iris/ }));
  await settle(8);
  const iris = state.agents.find((a) => a.name === "Iris");
  expect(fake.settings.get(iris?.id ?? "")?.enabled).toBe(false);
});

test("Create agent shows the address the server gives for a name it keeps for itself", async () => {
  const { fake, state } = await open("/team");
  await click(button("Create agent"));
  const dialog = screen().getByRole("dialog", { name: "Create agent" });
  await click(within(dialog).getByRole("option", { name: /^Iris/ }));
  await click(within(dialog).getByRole("button", { name: /^Continue/ }));
  await type(within(dialog).getByRole("textbox", { name: /^Name/ }), "Admin");
  expect(dialog.textContent).toContain("admin-agent@acme.agents.example.com");
  await click(within(dialog).getByRole("button", { name: /^Create Admin/ }));
  await settle(8);
  const admin = state.agents.find((a) => a.name === "Admin");
  expect(fake.settings.get(admin?.id ?? "")?.address).toBe("admin-agent@acme.agents.example.com");
});

test("sending on hold and a domain that broke are in the inbox by name, and open the workspace's email settings", async () => {
  const { router } = await open("/notifications", {
    change: (_, state) => {
      state.notifications = [
        notification({ id: "n1", kind: "mail_paused", latest: { reason: "bounce", percent: 6.2 } }),
        notification({ id: "n2", kind: "mail_domain", latest: { reason: "broken", title: "agents.example.org" } }),
      ];
    },
  });
  expect(shown()).toContain("too many of their emails came back");
  await click(button(/^agents\.example\.org stopped working/));
  await click(button("Open"));
  expect(router.state.location.pathname).toContain("/settings/email");
});

test("email an agent left without an answer is one line in the inbox, and opens where it waits", async () => {
  const left = (count: number, source: object = {}) =>
    notification({
      id: "n1",
      kind: "mail_unanswered",
      count,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { agentId: ADA_ID, ...source },
      latest: { text: "What the server says of it to an older app" },
    });
  const { router } = await open("/notifications", {
    change: (_, state) => {
      state.notifications = [left(3)];
    },
  });
  await click(button(/^Ada has 3 unanswered email conversations from outside/));
  expect(shown()).not.toContain("to an older app");
  await click(button("Open"));
  expect(router.state.location.search).toEqual({ tab: "email" });
  cleanup();
  const one = await open("/notifications", {
    change: (_, state) => {
      state.notifications = [left(1, { mailThreadId: "quote" })];
    },
  });
  await click(button(/^Ada has 1 unanswered email conversation from outside/));
  await click(button("Open"));
  expect(one.router.state.location.search).toEqual({ tab: "email", mail: "quote" });
  expect(shown()).toContain("Quote for 40 desk chairs");
});

test("a file the agent attached opens from its name for who sees it in the Drive", async () => {
  await open(TAB, {
    change: (mail) => {
      const out = mail.conversations.get("quote")?.items.find((i) => i.direction === "out");
      if (!out) throw new Error("no sample");
      out.attachments = [{ id: "not-mine", version: 1, name: "salaries.xlsx", size: 5 }];
    },
  });
  await click(button(/Quote for 40 desk chairs/));
  expect(shown()).toContain("salaries.xlsx");
  expect(screen().queryByRole("button", { name: "salaries.xlsx" })).toBeNull();
  cleanup();
  await open(TAB, {
    change: (mail, state) => {
      const out = mail.conversations.get("quote")?.items.find((i) => i.direction === "out");
      if (!out) throw new Error("no sample");
      void state.drive?.upload(ORG_ID, new File(["Tea 4"], "prices.txt", { type: "text/plain" })).then(({ id }) => {
        out.attachments = [{ id, version: 1, name: "prices.txt", size: 5 }];
      });
    },
  });
  await click(button(/Quote for 40 desk chairs/));
  await click(button("prices.txt"));
  expect(screen().getAllByRole("dialog").at(-1)?.textContent).toContain("Tea 4");
});
